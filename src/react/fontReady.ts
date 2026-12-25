/** Text is drawn on canvases, which do not wait for web fonts by themselves. */
export async function fontReady(): Promise<void> {
  await document.fonts?.load("96px Anton").catch(() => {});
}
