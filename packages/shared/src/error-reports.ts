/**
 * What may leave our systems in an error report (docs/03 §13; privacy policy: crash reports never
 * include messages, numbers or addresses). Every Sentry client (API, worker, web, admin, mobile)
 * passes its events through `cleanErrorEvent` as `beforeSend`.
 *
 * An allow-list, not a block-list: the event is rebuilt from the fields known to be safe, so
 * something a later SDK version starts collecting is dropped until someone adds it here. Free text
 * that stays (error messages) goes through `cleanErrorText`.
 */

const MAX_TEXT = 500;

/** Error text without phone numbers, emails, codes, tokens, coordinates, URL queries or row data. */
export function cleanErrorText(text: string): string {
  return (
    text
      // Bound the work first; the final cut is below.
      .slice(0, MAX_TEXT * 4)
      // Postgres: "Failing row contains (…)", "Key (phone)=(…)". Nothing after them is kept.
      .replace(/Failing row contains[\s\S]*/i, 'Failing row contains [removed]')
      .replace(/Key \(([^)]*)\)=\([\s\S]*/i, 'Key ($1)=[removed]')
      // JSON.parse quotes the input it failed on.
      .replace(/"[\s\S]*" is not valid JSON/, '[removed] is not valid JSON')
      .replace(/\b(Bearer|Basic)\s+[^\s"']+/gi, '$1 [removed]')
      .replace(/\beyJ[\w-]+(?:\.[\w-]*)*/g, '[token]')
      .replace(/[^\s"'<>()@]+@[^\s"'<>()@]+\.[A-Za-z]{2,}/g, '[email]')
      // The query and fragment of a URL or path can hold tokens, searches and phone numbers.
      .replace(/((?:https?:\/\/|\/)[^\s"'?#]*)[?#][^\s"']*/g, '$1')
      // Coordinates (4 or more decimals: about 10 m).
      .replace(/-?\b\d{1,3}\.\d{4,}\b/g, '[number]')
      // Phone numbers, and codes of 6 digits; not digits inside ids such as UUIDs.
      .replace(/(?<![\w-])\+?\d(?:[\s-]?\d){9,}(?![\w-])/g, '[number]')
      .replace(/(?<![\w.:-])\d{6}(?![\w-])/g, '[number]')
      // Long opaque strings: keys and tokens. (UUIDs, 36 characters with dashes, stay.)
      .replace(/(?<![\w-])[A-Za-z0-9_-]{40,}(?![\w-])/g, '[token]')
      .slice(0, MAX_TEXT)
  );
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null;

function pick(source: unknown, keys: readonly string[]): Json {
  const out: Json = {};
  if (!isObject(source)) return out;
  for (const key of keys) {
    const value = source[key];
    if (value === undefined) continue;
    out[key] = typeof value === 'string' ? cleanErrorText(value) : value;
  }
  return out;
}

/** The parts of each context that describe the software and the device model, not the person. */
const CONTEXTS: Record<string, readonly string[]> = {
  app: [
    'app_name',
    'app_version',
    'app_build',
    'app_identifier',
    'app_start_time',
    'in_foreground',
  ],
  browser: ['name', 'version'],
  device: ['manufacturer', 'brand', 'model', 'family', 'arch', 'simulator', 'memory_size'],
  os: ['name', 'version', 'build', 'kernel_version'],
  react_native_context: ['js_engine', 'fabric', 'turbo_module', 'expo', 'react_native_version'],
  runtime: ['name', 'version'],
  trace: ['trace_id', 'span_id'],
};

const FRAME = [
  'filename',
  'abs_path',
  'function',
  'module',
  'lineno',
  'colno',
  'in_app',
  'platform',
  'instruction_addr',
  'addr_mode',
  'debug_id',
] as const;

function cleanStack(stacktrace: unknown): unknown {
  if (!isObject(stacktrace) || !Array.isArray(stacktrace.frames)) return undefined;
  // Local variables and source lines are left out.
  return { frames: stacktrace.frames.map((f) => pick(f, FRAME)) };
}

function cleanBreadcrumb(crumb: unknown): Json | null {
  if (!isObject(crumb)) return null;
  const category = String(crumb.category ?? '');
  // Clicks and console lines can quote what is on the screen.
  if (/^(ui|console|sentry)/.test(category)) return null;
  const data = pick(crumb.data, ['method', 'url', 'status_code', 'from', 'to']);
  return {
    ...pick(crumb, ['timestamp', 'type', 'level', 'category']),
    ...(Object.keys(data).length > 0 ? { data } : {}),
  };
}

/** The event as it may be sent: rebuilt from the allowed fields. */
export function cleanErrorEvent<T extends object>(event: T): T {
  const e = event as Json;
  const out: Json = pick(e, [
    'event_id',
    'timestamp',
    'platform',
    'level',
    'logger',
    'release',
    'dist',
    'environment',
    'message',
    'type',
    'fingerprint',
    'sdk',
    'debug_meta',
    'sdkProcessingMetadata',
  ]);
  if (isObject(e.exception) && Array.isArray(e.exception.values))
    out.exception = {
      values: e.exception.values.filter(isObject).map((x) => ({
        ...pick(x, ['type', 'value', 'module', 'thread_id']),
        ...(isObject(x.mechanism) ? { mechanism: pick(x.mechanism, ['type', 'handled']) } : {}),
        ...(x.stacktrace ? { stacktrace: cleanStack(x.stacktrace) } : {}),
      })),
    };
  if (isObject(e.tags)) out.tags = pick(e.tags, Object.keys(e.tags));
  if (isObject(e.contexts)) {
    const contexts: Json = {};
    for (const [name, keys] of Object.entries(CONTEXTS))
      if (isObject(e.contexts[name])) contexts[name] = pick(e.contexts[name], keys);
    out.contexts = contexts;
  }
  // The address without its query; never headers, cookies or the body.
  if (isObject(e.request)) out.request = pick(e.request, ['method', 'url']);
  if (Array.isArray(e.breadcrumbs))
    out.breadcrumbs = e.breadcrumbs.map(cleanBreadcrumb).filter((b) => b !== null);
  return out as T;
}
