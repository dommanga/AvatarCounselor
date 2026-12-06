// Vertical level bars (seven, mirrored around the middle one) that follow a real input / output level, shown beside a microphone or
// speaker icon. The middle bar is the newest reading, the ones to its sides are the readings just before it, so the bars rise and fall
// with the sound and ripple outwards. Grey while quiet; a bar takes the accent colour only while it is above the noise floor.

const FLOOR = 0.06;
const BARS = 7;

// el: .vu with seven .vubars span children; everyMs: how often a new reading moves the older ones outwards
export function createVu(el, { everyMs = 90 } = {}) {
  const spans = [...el.querySelectorAll(".vubars span")];
  const mid = (spans.length - 1) / 2;
  const hist = new Array(Math.ceil(spans.length / 2)).fill(0); // hist[0] = newest ... hist[mid] = oldest
  let last = 0;
  const draw = () => {
    spans.forEach((s, i) => {
      const v = hist[Math.round(Math.abs(i - mid))];
      s.style.height = `${Math.round(14 + v * 86)}%`;
      s.classList.toggle("on", v > FLOOR);
    });
  };
  return {
    bars: BARS,
    // level 0..1
    push(level) {
      const v = Math.max(0, Math.min(1, level || 0));
      const now = performance.now();
      if (now - last < everyMs) hist[0] = Math.max(hist[0], v);
      else { hist.unshift(v); hist.pop(); last = now; }
      draw();
    },
    reset() { hist.fill(0); last = 0; draw(); },
  };
}
