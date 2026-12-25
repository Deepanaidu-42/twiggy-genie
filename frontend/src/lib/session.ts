import type { UserProfile } from "../types/api";

const TOKEN_STORAGE_KEY = "twiggy_genie_session_token";
const PROFILE_STORAGE_KEY = "twiggy_genie_session_profile";

export function saveSession(token: string, profile: UserProfile): void {
  sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
  sessionStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));
}

export function loadSessionToken(): string | null {
  return sessionStorage.getItem(TOKEN_STORAGE_KEY);
}

export function loadSessionProfile(): UserProfile | null {
  const raw = sessionStorage.getItem(PROFILE_STORAGE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as UserProfile;
  } catch {
    return null;
  }
}

export function clearSession(): void {
  sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  sessionStorage.removeItem(PROFILE_STORAGE_KEY);
}
