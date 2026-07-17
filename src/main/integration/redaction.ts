const SENSITIVE_KEY = /(?:authorization|proxy-authorization|cookie|set-cookie|api[_-]?key|token|secret|password|credential|private[_-]?key)/iu;
const ENVIRONMENT_KEY = /^(?:env|environment|processEnv)$/iu;
const PRIVATE_CONTENT_KEY = /^(?:captainMessage|rawMessage|prompt|transcript|conversationText)$/iu;

export class Redactor {
  private readonly knownSecrets: string[];
  private readonly privatePaths: string[];

  constructor(options: { knownSecrets?: Iterable<string | undefined>; privatePaths?: Iterable<string | undefined> } = {}) {
    this.knownSecrets = [...(options.knownSecrets ?? [])]
      .filter((value): value is string => typeof value === 'string' && value.length >= 8)
      .sort((left, right) => right.length - left.length);
    this.privatePaths = [...(options.privatePaths ?? [])]
      .filter((value): value is string => typeof value === 'string' && value.length > 1)
      .sort((left, right) => right.length - left.length);
  }

  redactText(input: string, maximumLength = 8_192): string {
    let value = input;
    for (const secret of this.knownSecrets) value = value.split(secret).join('<redacted>');
    for (const privatePath of this.privatePaths) value = value.split(privatePath).join('<private-path>');

    value = value
      .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/giu, '<redacted-private-key>')
      .replace(/\b(Authorization|Proxy-Authorization|Cookie|Set-Cookie)\s*:\s*[^\r\n]+/giu, '$1: <redacted>')
      .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/giu, 'Bearer <redacted>')
      .replace(/\b(?:sk-(?:ant-|proj-)?|xai-|gh[pousr]_|AIza|AKIA)[A-Za-z0-9_\-]{8,}/gu, '<redacted>')
      .replace(/([?&](?:access_?token|api_?key|token|secret|password|credential)=)[^&#\s]*/giu, '$1<redacted>')
      .replace(/\b([A-Z0-9_]*(?:TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL))\s*=\s*[^\s]+/gu, '$1=<redacted>')
      .replace(/([a-z][a-z0-9+.-]*:\/\/)([^\s/@:]+)(?::[^\s/@]*)?@/giu, '$1<redacted>@');

    return value.length > maximumLength ? `${value.slice(0, maximumLength)}...[truncated]` : value;
  }

  redactValue(value: unknown, depth = 0): unknown {
    if (depth > 8) return '<truncated>';
    if (typeof value === 'string') return this.redactText(value);
    if (Array.isArray(value)) return value.slice(0, 100).map((item) => this.redactValue(item, depth + 1));
    if (!value || typeof value !== 'object') return value;

    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value).slice(0, 100)) {
      if (ENVIRONMENT_KEY.test(key)) result[key] = '<environment-omitted>';
      else if (PRIVATE_CONTENT_KEY.test(key)) result[key] = '<private-content-omitted>';
      else if (SENSITIVE_KEY.test(key)) result[key] = '<redacted>';
      else result[key] = this.redactValue(child, depth + 1);
    }
    return result;
  }
}

export function credentialEnvironmentValues(environment: NodeJS.ProcessEnv): string[] {
  return Object.entries(environment)
    .filter(([key, value]) => Boolean(value) && SENSITIVE_KEY.test(key))
    .map(([, value]) => value!)
    .filter((value) => value.length >= 8);
}
