package notify

import (
	"context"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"invenio/backend/internal/store"
)

var channelNames = []string{"webhook", "email"}

type Options struct {
	Channels    []Channel
	MinSeverity string
	PublicURL   string
	Location    *time.Location
	Every       time.Duration
}

// Notifier sends the rows the alert evaluator put in the outbox. Delivery is
// at least once: a crash between sending and committing repeats a message.
type Notifier struct {
	pool *pgxpool.Pool
	log  *slog.Logger
	opt  Options
}

func New(pool *pgxpool.Pool, log *slog.Logger, opt Options) *Notifier {
	if opt.Every <= 0 {
		opt.Every = 10 * time.Second
	}
	if opt.MinSeverity == "" {
		opt.MinSeverity = "warning"
	}
	if opt.Location == nil {
		opt.Location = time.UTC
	}
	return &Notifier{pool: pool, log: log, opt: opt}
}

func (n *Notifier) Run(ctx context.Context) error {
	t := time.NewTicker(n.opt.Every)
	defer t.Stop()
	for {
		if err := n.RunOnce(ctx); err != nil && ctx.Err() == nil {
			n.log.Warn("notification run failed", slog.String("error", err.Error()))
		}
		select {
		case <-ctx.Done():
			return nil
		case <-t.C:
		}
	}
}

// RunOnce publishes which channels exist and sends what is due. One failing
// channel does not stop the other.
func (n *Notifier) RunOnce(ctx context.Context) error {
	q := store.New(n.pool)
	for _, name := range channelNames {
		ch := n.channel(name)
		p := store.UpsertNotifyChannelParams{Channel: name, MinSeverity: n.opt.MinSeverity}
		if ch != nil {
			target := ch.Target()
			p.Enabled, p.Target = true, &target
		}
		if err := q.UpsertNotifyChannel(ctx, p); err != nil {
			return err
		}
		if ch == nil {
			if err := q.CancelDisabledNotifications(ctx, name); err != nil {
				return err
			}
			continue
		}
		if err := n.deliver(ctx, ch); err != nil {
			return err
		}
	}
	return q.PruneNotifications(ctx)
}

func (n *Notifier) channel(name string) Channel {
	for _, c := range n.opt.Channels {
		if c.Name() == name {
			return c
		}
	}
	return nil
}

// deliver keeps the rows locked while sending, so a second worker skips them.
func (n *Notifier) deliver(ctx context.Context, ch Channel) error {
	return pgx.BeginFunc(ctx, n.pool, func(tx pgx.Tx) error {
		q := store.New(tx)
		rows, err := q.PendingNotifications(ctx, ch.Name())
		if err != nil || len(rows) == 0 {
			return err
		}
		// A test is its own message, so its result says something about it alone.
		var alertIDs []int64
		var items []Item
		for _, r := range rows {
			it := Item{Kind: r.Kind, At: r.CreatedAt}
			if r.Kind == "test" {
				if err := n.send(ctx, q, ch, []int64{r.ID}, []Item{it}); err != nil {
					return err
				}
				continue
			}
			if r.Severity != nil {
				it.Severity = *r.Severity
			}
			if r.Title != nil {
				it.Title = *r.Title
			}
			if r.SiteCode != nil {
				it.Site = *r.SiteCode
			}
			if r.OpenedAt != nil {
				it.At = *r.OpenedAt
			}
			if r.Kind == "resolved" && r.ResolvedAt != nil {
				it.At = *r.ResolvedAt
			}
			alertIDs, items = append(alertIDs, r.ID), append(items, it)
		}
		if len(items) == 0 {
			return nil
		}
		return n.send(ctx, q, ch, alertIDs, items)
	})
}

func (n *Notifier) send(ctx context.Context, q *store.Queries, ch Channel, ids []int64, items []Item) error {
	if err := ch.Send(ctx, Format(items, n.opt.PublicURL, n.opt.Location)); err != nil {
		code := Code(err)
		n.log.Warn("notification not delivered", slog.String("channel", ch.Name()), slog.String("error_code", code), slog.Int("items", len(items)))
		if err := q.MarkNotificationsFailed(ctx, store.MarkNotificationsFailedParams{Ids: ids, Error: &code}); err != nil {
			return err
		}
		return q.RecordChannelFailure(ctx, store.RecordChannelFailureParams{Channel: ch.Name(), LastError: &code})
	}
	if err := q.MarkNotificationsSent(ctx, ids); err != nil {
		return err
	}
	return q.RecordChannelSuccess(ctx, ch.Name())
}
