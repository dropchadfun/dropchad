/**
 * The Server Sent Events answers, the drop live stream and the overlay feed. `streamSSE` sends
 * `Cache-Control: no-cache`; `no-transform` is added so no proxy compresses the stream or holds
 * its frames back.
 */
export function noTransform(response: Response): Response {
  response.headers.set("cache-control", "no-cache, no-transform");
  return response;
}
