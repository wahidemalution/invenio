import { number, rangedSeries } from "./data";

export function setupChart(canvas, tooltip, range, power, announce) {
  const wrap = canvas.parentElement;
  let values = [];
  let left = 0;
  let step = 0;
  let activePoint = null;
  const finalTime = new Date('2026-12-09T09:42:00+07:00');
  const hoursByRange = { '1j':1, '6j':6, '24j':24, '7h':168, '30h':720 };
  const sampleTime = (index, withDate) => {
    const offset = hoursByRange[range] * (1 - index / (values.length - 1));
    const time = new Date(finalTime.getTime() - offset * 3600000);
    const options = withDate ? {day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'} :
      hoursByRange[range] > 24 ? {day:'numeric',month:'short'} : {hour:'2-digit',minute:'2-digit'};
    return new Intl.DateTimeFormat('id-ID', { ...options, timeZone:'Asia/Jakarta', hour12:false }).format(time);
  };

  const drawChart = () => {
    const ctx = canvas.getContext('2d');
    const width = wrap.clientWidth;
    const height = wrap.clientHeight;
    const scale = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    ctx.scale(scale, scale);
    const style = getComputedStyle(document.documentElement);
    const label = style.getPropertyValue('--muted-foreground').trim();
    const line = style.getPropertyValue('--border').trim();
    const stroke = style.getPropertyValue('--chart-1').trim();
    const factor = power / 24.8;
    values = rangedSeries[range].map(value => value === null ? null : value * factor);
    const observed = values.filter(value => value !== null);
    const min = Math.min(...observed);
    const max = Math.max(...observed);
    const roughStep = (max - min) / 3.5;
    const magnitude = 10 ** Math.floor(Math.log10(roughStep));
    const tickStep = Math.ceil(roughStep / magnitude) * magnitude;
    const upper = Math.ceil(max / tickStep) * tickStep;
    const lower = Math.min(upper - 4 * tickStep, Math.floor(min / tickStep) * tickStep);
    const tickCount = Math.round((upper - lower) / tickStep);
    const tickDigits = Math.max(0,-Math.floor(Math.log10(tickStep)));
    left = 31;
    const right = width - 20;
    const top = 12;
    const bottom = height - 24;
    step = (right - left) / (values.length - 1);
    const x = index => left + step * index;
    const y = value => bottom - (value - lower) / (upper - lower) * (bottom - top);
    ctx.font = '10px Inter, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    ctx.fillStyle = label;
    ctx.strokeStyle = line;
    ctx.lineWidth = 1;
    for (let tick = 0; tick <= tickCount; tick++) {
      const value = lower + tickStep * tick;
      const py = y(value);
      ctx.fillText(number(value, tickDigits), left - 8, py);
      ctx.beginPath();
      ctx.moveTo(left, py + .5);
      ctx.lineTo(right, py + .5);
      ctx.stroke();
    }
    const ticks = width < 400 ? 3 : 5;
    ctx.textAlign = 'center';
    for (let tick = 0; tick <= ticks; tick++) {
      const index = Math.round((values.length - 1) * tick / ticks);
      const text = sampleTime(index, range === '24j' && (tick === 0 || tick === ticks));
      const half = ctx.measureText(text).width / 2 + 2;
      ctx.fillText(text, Math.max(half, Math.min(width - half,x(index))), height - 10);
    }
    const segments = [[]];
    values.forEach((value,index) => {
      if (value === null) segments.push([]);
      else segments[segments.length - 1].push([x(index),y(value)]);
    });
    for (const segment of segments) {
      if (!segment.length) continue;
      ctx.beginPath();
      segment.forEach(([px,py],i) => i === 0 ? ctx.moveTo(px,py) : ctx.lineTo(px,py));
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();
    }
    if (activePoint !== null && values[activePoint] !== undefined) {
      const px = x(activePoint);
      ctx.beginPath();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      ctx.moveTo(px,top);
      ctx.lineTo(px,bottom);
      ctx.stroke();
      ctx.setLineDash([]);
      if (values[activePoint] !== null) {
        ctx.beginPath();
        ctx.fillStyle = stroke;
        ctx.arc(px,y(values[activePoint]),4,0,Math.PI * 2);
        ctx.fill();
      }
      const reading = values[activePoint] === null ? 'Data tidak tersedia' : `${number(values[activePoint],2)} kW`;
      tooltip.textContent = `${sampleTime(activePoint, true)} · ${reading}`;
      tooltip.hidden = false;
      const margin = tooltip.offsetWidth / 2;
      tooltip.style.left = `${Math.max(margin, Math.min(width - margin, px))}px`;
    } else {
      tooltip.hidden = true;
    }
  };
  const pointerMove = event => {
    const index = Math.round((event.offsetX - left) / step);
    activePoint = Math.max(0,Math.min(values.length - 1,index));
    drawChart();
  };
  const hideTooltip = () => { activePoint = null; drawChart(); };
  canvas.addEventListener('pointerleave',hideTooltip);
  canvas.addEventListener('blur',hideTooltip);
  const keyDown = event => {
    if (!['ArrowLeft','ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const delta = event.key === 'ArrowLeft' ? -1 : 1;
    activePoint = Math.max(0,Math.min(values.length - 1,(activePoint ?? (delta === 1 ? -1 : values.length)) + delta));
    drawChart();
    announce(tooltip.textContent);
  };
  canvas.addEventListener('pointermove',pointerMove);
  canvas.addEventListener('keydown',keyDown);
  const resize = new ResizeObserver(drawChart);
  resize.observe(wrap);
  drawChart();
  return () => {
    resize.disconnect();
    canvas.removeEventListener('pointermove',pointerMove);
    canvas.removeEventListener('keydown',keyDown);
    canvas.removeEventListener('pointerleave',hideTooltip);
    canvas.removeEventListener('blur',hideTooltip);
  };
}
