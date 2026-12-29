export type Size = { name: string; width: number; height: number };

export type WebApp = {
  compose: string;
  service: string;
  port: number;
  readyPath: string;
  waitSeconds: number;
  routes: string[];
  sizes: Size[];
  fullPage: boolean;
};

const PICTURE_LIMIT = 40;

const DEFAULT_SIZES: Size[] = [
  { name: "mobile", width: 390, height: 844 },
  { name: "desktop", width: 1440, height: 900 },
];

export const inputSchema = {
  type: "object",
  required: ["compose", "service", "port"],
  additionalProperties: false,
  properties: {
    compose: { type: "string", description: "Path of the Compose file, relative to the workspace" },
    service: { type: "string", description: "Compose service that serves the web app" },
    port: { type: "integer", description: "Port the app listens on inside its container" },
    ready_path: { type: "string", description: "Path that answers once the app is up. Default /" },
    wait_seconds: { type: "integer", description: "How long to wait for the app, 1 to 600. Default 120" },
    routes: { type: "array", items: { type: "string" }, description: "Paths to photograph. Default /" },
    sizes: {
      type: "array",
      description: "Browser sizes. Default is mobile 390 x 844 and desktop 1440 x 900",
      items: {
        type: "object",
        required: ["name", "width", "height"],
        additionalProperties: false,
        properties: {
          name: { type: "string" },
          width: { type: "integer" },
          height: { type: "integer" },
        },
      },
    },
    full_page: { type: "boolean", description: "Photograph the whole page, not only the visible part" },
  },
};

function text(value: unknown, field: string, pattern: RegExp) {
  if (typeof value !== "string" || !pattern.test(value)) throw new Error(`${field} is missing or not valid`);
  return value;
}

function whole(value: unknown, field: string, min: number, max: number) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${field} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

function list(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${field} must be a list with at least one entry`);
  return value;
}

const PATH = /^\/(?![/\\])[^\s\\]*$/;

export function readWebApp(input: unknown): WebApp {
  const fields = (input ?? {}) as Record<string, unknown>;
  const app: WebApp = {
    compose: text(fields.compose, "compose", /^[^-\0][^\0]*$/),
    service: text(fields.service, "service", /^[a-zA-Z0-9_][\w.-]*$/),
    port: whole(fields.port, "port", 1, 65535),
    readyPath: text(fields.ready_path ?? "/", "ready_path", PATH),
    waitSeconds: whole(fields.wait_seconds ?? 120, "wait_seconds", 1, 600),
    routes: list(fields.routes ?? ["/"], "routes").map((route) => text(route, "routes", PATH)),
    sizes: list(fields.sizes ?? DEFAULT_SIZES, "sizes").map((entry) => {
      const size = (entry ?? {}) as Record<string, unknown>;
      return {
        name: text(size.name, "sizes.name", /^[\w-]{1,40}$/),
        width: whole(size.width, "sizes.width", 200, 3840),
        height: whole(size.height, "sizes.height", 200, 3840),
      };
    }),
    fullPage: fields.full_page === true,
  };
  if (app.routes.length * app.sizes.length > PICTURE_LIMIT) {
    throw new Error(`Routes times sizes must be at most ${PICTURE_LIMIT} pictures`);
  }
  return app;
}
