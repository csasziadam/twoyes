import type { IncomingMessage, ServerResponse } from "node:http";

const MAX_BODY = 64 * 1024;

export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function readBody(request: IncomingMessage): Promise<string> {
  let body = "";
  for await (const chunk of request.setEncoding("utf8")) {
    body += chunk;
    if (body.length > MAX_BODY) throw new HttpError(413, "Request is too large");
  }
  return body;
}

export function reply(
  response: ServerResponse,
  status: number,
  contentType: string,
  body: string | Buffer,
): void {
  response.writeHead(status, {
    "content-type": contentType,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(body);
}

/** Runs a request handler and turns whatever it throws into a plain answer. */
export function handleWith(
  handler: (request: IncomingMessage, response: ServerResponse) => Promise<void>,
) {
  return (request: IncomingMessage, response: ServerResponse): void => {
    handler(request, response).catch((error: unknown) => {
      const known = error instanceof HttpError;
      if (!known) console.error(error);
      if (response.headersSent) response.end();
      else reply(response, known ? error.status : 500, "text/plain", known ? error.message : "Error");
    });
  };
}
