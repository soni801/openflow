export const VALID_TOKEN_SCOPES = [
  'read:accounts',
  'read:transactions',
  'write:transactions',
  'read:budget',
  'write:budget',
  'sync:trigger',
] as const;

export type TokenScope = (typeof VALID_TOKEN_SCOPES)[number];

export interface HealthResponse {
  status: string;
  database: string;
  version: string;
}

export interface AuthUserResponse {
  id: string;
  email: string;
  display_name: string;
  base_currency: string;
  auth_method: string;
  scopes: string[];
}

export interface RegisterRequest {
  email: string;
  password: string;
  display_name: string;
  base_currency: string;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface ApiTokenSummary {
  id: string;
  name: string;
  token_prefix: string;
  scopes: string[];
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface CreateApiTokenRequest {
  name: string;
  scopes: TokenScope[];
  expires_in_days?: number | null;
}

export interface CreateApiTokenResponse {
  token: ApiTokenSummary;
  plaintext_token: string;
}

export interface ProblemDetails {
  type?: string;
  title?: string;
  status?: number;
  detail?: string;
  instance?: string;
}

/**
 * Error thrown by the API client, normalized from RFC 7807 Problem Details.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly title: string;
  readonly detail: string;

  constructor(status: number, title: string, detail: string) {
    super(detail || title || `Request failed with status ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.title = title;
    this.detail = detail;
  }
}

async function parseErrorResponse(response: Response): Promise<ApiError> {
  const status = response.status;
  const fallbackTitle = response.statusText || 'Request Error';

  const contentType = response.headers.get('content-type') ?? '';
  if (
    contentType.includes('application/problem+json') ||
    contentType.includes('application/json')
  ) {
    try {
      const problem = (await response.json()) as ProblemDetails;
      const title = problem.title ?? fallbackTitle;
      const detail = problem.detail ?? title;
      return new ApiError(problem.status ?? status, title, detail);
    } catch {
      return new ApiError(status, fallbackTitle, `Request failed (${status})`);
    }
  }

  try {
    const text = (await response.text()).trim();
    return new ApiError(
      status,
      fallbackTitle,
      text || `Request failed with status ${status}`,
    );
  } catch {
    return new ApiError(
      status,
      fallbackTitle,
      `Request failed with status ${status}`,
    );
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('Accept', 'application/json, application/problem+json');

  const response = await fetch(path, {
    ...init,
    credentials: 'include',
    headers,
  });

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const text = await response.text();
  if (!text) {
    return undefined as T;
  }

  return JSON.parse(text) as T;
}

export const api = {
  getHealth: (): Promise<HealthResponse> =>
    request<HealthResponse>('/api/v1/health'),

  register: (payload: RegisterRequest): Promise<AuthUserResponse> =>
    request<AuthUserResponse>('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (payload: LoginRequest): Promise<AuthUserResponse> =>
    request<AuthUserResponse>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  logout: (): Promise<void> =>
    request<void>('/api/v1/auth/logout', {
      method: 'POST',
    }),

  getMe: (): Promise<AuthUserResponse> =>
    request<AuthUserResponse>('/api/v1/auth/me'),

  listTokens: (): Promise<ApiTokenSummary[]> =>
    request<ApiTokenSummary[]>('/api/v1/tokens'),

  createToken: (
    payload: CreateApiTokenRequest,
  ): Promise<CreateApiTokenResponse> =>
    request<CreateApiTokenResponse>('/api/v1/tokens', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  revokeToken: (id: string): Promise<void> =>
    request<void>(`/api/v1/tokens/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
};
