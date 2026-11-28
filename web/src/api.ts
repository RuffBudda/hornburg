const messages: Record<string, string> = {
  network: 'Could not connect to Hornburg. Check your connection and try again.',
  cross_origin: 'This request did not come from the Hornburg site. Reload the page and try again.',
  invalid_credentials: 'That email or password is incorrect.',
  invalid_code: 'That code is not right. Check the app and try again.',
  two_step_required: 'This room requires two-step sign-in',
  enable_two_step_first: 'Turn on two-step sign-in for your own account first.',
  already_enabled: 'Two-step sign-in is already on.',
  not_enabled: 'Two-step sign-in is already off.',
  setup_not_started: 'Start setting up two-step sign-in again.',
  locked: 'This account is locked. Try again in 15 minutes.',
  not_signed_in: 'Your session has ended. Sign in to continue.',
  link_invalid: 'This link has already been used or has expired. Ask your administrator for a new one.',
  password_too_short: 'Use a password with at least 12 characters.',
  password_too_long: 'Use a password with 200 characters or fewer.',
  wrong_password: 'The current password is incorrect.',
  forbidden: 'You do not have access to do this.',
  not_found: 'This item is unavailable or you do not have access to it.',
  terms_required: 'Accept the terms of access to continue.',
  room_frozen: 'This room is frozen. Access for team members is paused.',
  access_expired: 'Your access to this room has ended. Contact the person who invited you.',
  room_not_active: 'This room is read-only.',
  invalid_transition: 'The room cannot change to that status.',
  already_set_up: 'Hornburg is already set up. You can sign in.',
  email_in_use: 'An account already uses this email address.',
  invalid_email: 'Enter a valid email address.',
  invalid_name: 'Enter a valid name within the character limit.',
  already_member: 'This person is already in the room.',
  already_has_password: 'This person already has a password and can sign in.',
  account_shared_with_another_firm: 'This account is managed by or shared with another firm. Hornburg prevents this firm from issuing a sign-in link for it.',
  cannot_disable_self: 'You cannot disable your own account.',
  cannot_demote_self: 'You cannot remove your own administrator role.',
  cannot_expire_self: 'You cannot set an end date for your own access.',
  invalid_date: 'Enter a valid date and time.',
  team_required: 'Select a team for this member.',
  unknown_team: 'The selected team is unavailable.',
  invalid_limit: 'Enter a whole number from 0 to 100,000, or leave it blank for unlimited.',
  invalid_timeout: 'Enter a whole number from 5 to 720 minutes.',
  cannot_move_into_itself: 'Choose a destination outside this folder and its subfolders.',
  file_too_large: 'The PDF exceeds 50 MB.',
  nothing_to_download: 'There is nothing here that you can download.',
  too_much_to_download: 'That is too much for one download. Download one folder at a time.',
  archive_too_large: 'This room is too large to archive in one file.',
  archive_first: 'Archive the room before erasing it.',
  name_does_not_match: 'The name does not match. Type the room name exactly.',
  not_pdf: 'Choose a valid PDF file.',
  active_content: 'This PDF contains scripts or attached files, so it was not accepted. Save it as a plain PDF and upload again.',
  encrypted: 'The PDF is password-protected or encrypted.',
  damaged: 'The PDF is damaged and could not be opened.',
  empty: 'The PDF contains no pages.',
  processing_failed: 'Hornburg could not process this PDF.',
  storage_failed: 'Hornburg could not store this PDF.',
  qa_paused: 'Q&A is paused. New questions are temporarily unavailable.',
  daily_limit_reached: 'Your team has reached its daily question limit.',
  question_limit_reached: 'Your team has reached its total question limit.',
  unknown_document: 'The selected document is no longer available.',
  unknown_question: 'The selected follow-up question is no longer available.',
  unknown_assignee: 'Choose a room administrator.',
  already_disclosed: 'An answer can no longer be edited after disclosure or closure.',
  already_answered: 'This question has already been disclosed or closed.',
  no_answer: 'Save an answer before disclosing it.',
  closed: 'This question has been closed.',
};

export class ApiError extends Error {
  constructor(public status: number, public code: string) {
    super(messages[code] ?? (
      status === 401 ? messages.not_signed_in :
      status === 403 ? messages.forbidden :
      status === 404 ? messages.not_found :
      status === 410 ? messages.link_invalid :
      status === 423 ? messages.locked :
      status === 428 ? messages.terms_required :
      status === 409 ? 'This action conflicts with a recent change. Refresh and try again.' :
      status === 422 ? 'Check the information you entered and try again.' :
      'Hornburg could not complete the request. Try again.'
    ));
  }
}

export function readable(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Something went wrong. Try again.';
}

export function processingError(code: string | null): string {
  return (code && messages[code]) || messages.processing_failed;
}

type Listener = (error: ApiError, path: string) => void;
let listener: Listener | undefined;

export function onApiError(next: Listener) {
  listener = next;
  return () => { if (listener === next) listener = undefined; };
}

function fail(status: number, data: unknown, path: string): never {
  const code = typeof data === 'object' && data !== null && 'error' in data && typeof data.error === 'string'
    ? data.error : '';
  const error = new ApiError(status, code);
  listener?.(error, path);
  throw error;
}

export const apiUrl = (path: string) => '/api' + path;
export const roomPath = (id: string) => '/rooms/' + encodeURIComponent(id);

export function withQuery(path: string, entries: Record<string, string | number | undefined>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(entries)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  return params.size ? path + '?' + params.toString() : path;
}

async function request(path: string, init?: RequestInit) {
  let response: Response;
  try {
    response = await fetch(apiUrl(path), { ...init, credentials: 'same-origin' });
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    throw new ApiError(0, 'network');
  }
  if (!response.ok) fail(response.status, await response.json().catch(() => null), path);
  return response;
}

export const api = {
  get: async <T>(path: string, signal?: AbortSignal): Promise<T> =>
    (await request(path, { signal })).json(),
  send: async <T = { ok: boolean }>(path: string, method: 'POST' | 'PATCH' | 'PUT', body?: object): Promise<T> =>
    (await request(path, {
      method,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    })).json(),
  page: async (path: string, signal: AbortSignal) =>
    (await request(path, { signal, cache: 'no-store' })).arrayBuffer(),
  upload(path: string, file: File, onProgress: (percent: number) => void, signal: AbortSignal) {
    return new Promise<{ id: string; n: number }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', apiUrl(path));
      xhr.responseType = 'json';
      xhr.setRequestHeader('Content-Type', 'application/pdf');
      const abort = () => xhr.abort();
      xhr.onloadend = () => signal.removeEventListener('abort', abort);
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress(Math.round(100 * event.loaded / event.total));
      };
      xhr.onload = () => {
        try {
          if (xhr.status < 200 || xhr.status >= 300) fail(xhr.status, xhr.response, path);
          const result = xhr.response as { id: string; n: number } | null;
          if (!result?.id) throw new ApiError(500, 'invalid_response');
          resolve(result);
        } catch (error) { reject(error); }
      };
      xhr.onerror = () => reject(new ApiError(0, 'network'));
      xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'));
      if (signal.aborted) {
        reject(new DOMException('Upload cancelled', 'AbortError'));
        return;
      }
      signal.addEventListener('abort', abort, { once: true });
      xhr.send(file);
    });
  },
  csv: async (path: string, filename: string) => saveFile(await (await request(path)).blob(), filename),
};

export function saveFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** What this deployment offers. Filled in from /auth/status before any screen is shown. */
export const features = { twoStep: false };
