export interface Target {
  path: string;
  start: number;
  end: number;
  quote: string;
  prefix?: string;
  suffix?: string;
  asset?: string;
  digest?: string;
  region?: [number, number, number, number];
  time?: number;
  step?: string;
}
export interface Thread {
  id: string;
  target: Target;
  body: string;
  author: string;
  resolved: boolean;
  outdated?: boolean;
  url?: string;
  replies: { author: string; body: string }[];
  canResolve?: boolean;
  canReply?: boolean;
}
export interface Review {
  mode: "local" | "github";
  path: string;
  files: string[];
  revision: string;
  source: string;
  threads: Thread[];
  user: string;
  patch?: string;
  url?: string;
  canPost: boolean;
}
// Same-origin /api/{action}?owner=...&repo=...&pr=...&file=... (local ignores owner/repo/pr).
// GET review -> Review, GET asset&path=<repo relative>&revision=... -> raw. GET review file optional.
// POST application/json, X-Review: 1, response {ok:true} or HTTP error {error:string}.
// save {revision,source}; create {revision,target,body,scope?:'line'|'file'|'conversation'};
// reply {id,body}; resolve {id,resolved}. 409 for stale or invalid placement (include suggested scope as {scope}).
// Hosted 401 {login:string} for sign-in. Local launch /?session=... exchanged server-side for cookie.
