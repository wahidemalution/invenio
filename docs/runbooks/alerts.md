# Runbook: alerts, alert storm, maintenance windows

Covers M6 (ADR-0009). Screenshots come from the e2e stack with synthetic Dell
mocks on `192.0.2.0/24`; no real BMC was contacted.

## How an alert lives

The worker evaluates every rule against the stored monitoring data every 30 s.

1. **Terbuka**: the condition was detected. One active alert exists per rule,
   BMC and component; a repeat updates it instead of opening another.
2. **Diakui**: somebody took it (**Akui**). Evaluation continues.
3. **Selesai**: automatic after **two** consecutive fresh healthy
   observations, or by hand with a reason (**Selesaikan**).

Missing or stale data never closes an alert. An alert resolved by hand opens
again at the next evaluation if the condition is still there, as a new entry.

Special cases:

- **A part was removed on purpose**: resolve *Komponen diduga hilang* by hand
  with the reason. It stays closed until the part returns and disappears
  again. If that part also had a *Komponen kritis* alert, resolve it too.
- **Monitoring switched off or BMC archived**: its alerts close with the
  reason *Pemantauan BMC dihentikan*. That is not a recovery.
- **An acknowledged warning turns critical**: it returns to **Terbuka** and
  needs a new **Akui**.

| Rule | Tingkat | Opens when |
|---|---|---|
| BMC tidak terjangkau | Kritis | 3 consecutive failed attempts without an answer |
| Kredensial BMC ditolak, Sertifikat BMC tidak cocok | Kritis | immediately |
| Data basi | Peringatan | host status is stale although the BMC is reachable |
| Komponen kritis / bermasalah | Kritis / Peringatan | the BMC reports that health for the component |
| Komponen diduga hilang | Peringatan | absent from two complete inventories |
| Suhu inlet tinggi | Peringatan / Kritis | 3 fresh samples above 35 °C / 40 °C |
| Credential vault unavailable, Credential vault mismatch | Critical | no answer for several checks; the two databases disagree in two checks in a row |
| Credential release refused, Vault certificate expiring | Warning | a refusal in the last hour; under 30 days left (critical when expired) |
| Collector tidak aktif | Kritis | no collector heartbeat for 60 s |
| Polling tertunda | Peringatan | the oldest due poll is over 120 s late |

Thresholds are in the table `alert_settings`: one default row and an optional
row per site; a site row replaces the default row for that site's BMCs. The
collector rules always use the default row. M6 has no screen for them.

Seeing alerts needs `monitoring.read`. **Akui**, **Selesaikan** and
maintenance windows need `alerts.ack` (role *NOC operator*) for that site.
Every one of these actions is in the audit log.

![Alert page](img/m6-alerts.png)
![Alert detail](img/m6-alert-detail.png)

There is no e-mail or webhook delivery yet; the alert page, the overview and
their live updates are the only notification channel.

## "Evaluasi alert berhenti"

This notice on the overview and the alert page means no evaluation finished in
the last 2 minutes. Alerts neither open nor close, so an empty list says
nothing.

1. Check that the `worker` service runs and look in its log for
   `alert evaluation failed`.
2. Restart the worker after fixing the cause. Nothing is lost: the next run
   evaluates the stored state.

`alert not stored` in the log concerns one alert only; the others continue.

## Alert storm

1. Open Monitoring → **Alert**, Tingkat **Kritis**. Look for **Collector tidak
   aktif** first: while it is active, *BMC tidak terjangkau* and *Data basi*
   are not opened per device, because the collector is the single cause.
   Follow [Collector down](monitoring.md#collector-down).
2. No collector alert, but many *BMC tidak terjangkau* on one site: suspect
   the management network or VPN of that site, not the servers. Filter by
   **Site** to confirm that other sites are fine.
3. Many *Kredensial BMC ditolak* at once: somebody rotated BMC passwords.
   Replace each credential in the device's BMC tab. Do not try other
   passwords; each attempt counts toward the BMC's own lockout.
4. *Polling tertunda*: the collector is alive but overloaded, or one site is
   very slow. Check the collector log and `COLLECTOR_WORKERS`.
5. Work that is already planned: create a maintenance window (below). It
   labels the alerts and does not hide or close them.

Alerts close by themselves after the cause is gone and two healthy
observations arrived, usually 1 to 2 minutes for host status and up to 10
minutes for components.

## Maintenance window

Operasi → **Pemeliharaan** → **Jadwalkan pemeliharaan**.

- Scope: a whole site, or selected devices of one site. At most 14 days.
- Times are in the application's display timezone, shown under the field.
- Polling continues. Alerts in scope are labelled **Ditekan pemeliharaan**
  within 30 s; history records when that started and ended.
- **Akhiri** ends a running window now; **Batalkan** cancels a planned one.
  Alerts that are still active lose the label at the next evaluation.

![Pemeliharaan](img/m6-maintenance.png)

## Power and temperature

Monitoring → **Daya & Termal** adds up the last fresh reading of each active
server. Servers without a fresh reading lower the coverage text ("2 dari 4
server terbaca"); they are never counted as 0 W.

Device history is on the same page and in the device's **Kesehatan** tab
(*Sensor & tren*):

| Range | Data |
|---|---|
| 1 jam, 6 jam | every reading |
| 24 jam | 5-minute minimum, average, maximum |
| 7 hari | hourly, from raw readings |
| 30 hari | stored hourly summaries, up to the last closed hour |

The line breaks where data is missing. Energy is an estimate over the covered
time only, and the text says how much of the range that is.

![Daya dan Termal](img/m6-power.png)

## Live updates

Pages refresh through `GET /api/v1/events/stream` (Server-Sent Events) and
poll every 15 s regardless, so a blocked stream only makes them slower. A
reverse proxy in front of the application must not buffer or compress that
path. The stream ends when the session ends; an open page that only holds the
stream does not extend the session.
