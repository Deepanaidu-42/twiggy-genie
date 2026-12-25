import { useEffect, useState } from "react";
import { ChatWorkspace } from "./components/ChatWorkspace";
import { OnboardingView } from "./components/OnboardingView";
import { fetchProfile } from "./lib/api";
import {
  clearSession,
  loadSessionProfile,
  loadSessionToken,
  saveSession,
} from "./lib/session";
import type { UserProfile } from "./types/api";

export function App() {
  const [token, setToken] = useState<string | null>(() => loadSessionToken());
  const [user, setUser] = useState<UserProfile | null>(() => loadSessionProfile());
  const [verifying, setVerifying] = useState<boolean>(
    () => Boolean(loadSessionToken()),
  );

  useEffect(() => {
    const existingToken = loadSessionToken();
    if (!existingToken) {
      setVerifying(false);
      return;
    }

    let cancelled = false;
    fetchProfile(existingToken)
      .then((profile) => {
        if (!cancelled) {
          saveSession(existingToken, profile);
          setToken(existingToken);
          setUser(profile);
        }
      })
      .catch(() => {
        if (!cancelled) {
          clearSession();
          setToken(null);
          setUser(null);
        }
      })
      .finally(() => {
        if (!cancelled) setVerifying(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const handleAuthenticated = (nextToken: string, nextUser: UserProfile) => {
    saveSession(nextToken, nextUser);
    setToken(nextToken);
    setUser(nextUser);
  };

  const handleSignOut = () => {
    clearSession();
    setToken(null);
    setUser(null);
  };

  if (verifying) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#faf8f5] text-sm text-stone-600">
        Restoring your Twiggy Genie session…
      </div>
    );
  }

  if (!token || !user) {
    return <OnboardingView onAuthenticated={handleAuthenticated} />;
  }

  return (
    <ChatWorkspace token={token} user={user} onSignOut={handleSignOut} />
  );
}

export default App;
