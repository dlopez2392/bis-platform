import type { FrameLocator, Page } from "@playwright/test";

/**
 * A public page hosted the way a client's site hosts it, with every layout
 * shift its own document reports written down.
 *
 * The host is a page that was NAVIGATED to and keeps producing frames, because
 * that is what a real site does while an embed loads, and a `setContent` host
 * does not reproduce what this exists to catch (forms.spec.ts found that out;
 * its own copy of this harness predates this file). It is answered here, on
 * the app's own origin, and never reaches the app.
 *
 * The frame is 560px tall, the height embed.js gives an embed before the page
 * reports its own. A shift's score is measured against the frame's viewport,
 * so the height is part of what a threshold means.
 *
 * This only arranges the page: the caller sets up its own routes (what it
 * delays, what it refuses) and then navigates to `hostUrl`. Use a FRESH page;
 * a second visit to the same host address does not reproduce the stylesheet
 * case either.
 */
export async function hostInFrame(
  page: Page, baseURL: string | undefined, framePath: string, width: number,
): Promise<{ hostUrl: string; frame: FrameLocator }> {
  const hostUrl = new URL("/__e2e-embed-host", baseURL).href;
  await page.route(hostUrl, (route) => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><body style="margin:0">
      <div id="tick" style="height:20px"></div>
      <iframe id="f" src="${new URL(framePath, baseURL).href}" style="width:${width}px;height:560px;border:0"></iframe>
      <script>let n = 0; (function loop() {
        document.getElementById("tick").style.width = (n++ % 50) + "px"; requestAnimationFrame(loop);
      })();</script>
    </body>`,
  }));
  // Runs in the frame too. Each entry keeps what moved, so a failure names the
  // element instead of only a number.
  await page.addInitScript(() => {
    const shifts: FrameShift[] = [];
    (window as unknown as { __shifts: FrameShift[] }).__shifts = shifts;
    type Source = { node: Node | null; previousRect: DOMRectReadOnly; currentRect: DOMRectReadOnly };
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry as unknown as { value: number; sources?: Source[] };
        shifts.push({
          value: shift.value,
          moved: (shift.sources ?? []).map((source) => {
            const el = source.node instanceof Element ? source.node : source.node?.parentElement;
            const name = el ? `${el.tagName.toLowerCase()}.${el.className}` : "?";
            return `${name} y${Math.round(source.previousRect.y)}→y${Math.round(source.currentRect.y)}`;
          }),
        });
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
  return { hostUrl, frame: page.frameLocator("#f") };
}

export type FrameShift = { value: number; moved: string[] };

/** Every layout shift the framed document has reported so far. */
export async function frameShifts(frame: FrameLocator): Promise<FrameShift[]> {
  return frame.locator("html").evaluate(() => (window as unknown as { __shifts: FrameShift[] }).__shifts);
}

/** For an assertion's message: what moved, and by how much it scored. */
export function describeShifts(shifts: FrameShift[]): string {
  if (shifts.length === 0) return "no layout shifts inside the frame";
  return `layout shifts inside the frame: ${shifts.map((s) => `${s.value.toFixed(4)} (${s.moved.join(", ")})`).join("; ")}`;
}
