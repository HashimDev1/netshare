import { useCallback, useEffect, useState } from "react";
import { AuthContext } from "./authState";
import axiosInstance from "../api/axiosInstance";
import { isTemporaryFailure, readStoredUser } from "./authSessionHelpers";

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(() => localStorage.getItem("netshare_token"));
  const [authLoading, setAuthLoading] = useState(true);

  const clearSession = useCallback(() => {
    localStorage.removeItem("netshare_token");
    localStorage.removeItem("netshare_user");
    setToken(null);
    setUser(null);
  }, []);

  const fetchMe = useCallback(async () => {
    const currentToken = localStorage.getItem("netshare_token");
    if (!currentToken) {
      clearSession();
      setAuthLoading(false);
      return null;
    }

    try {
      const res = await axiosInstance.get("/auth/me");
      const verifiedUser = res.data?.user;
      if (!verifiedUser || verifiedUser.isVerified !== true) {
        clearSession();
        return null;
      }
      localStorage.setItem("netshare_user", JSON.stringify(verifiedUser));
      setToken(currentToken);
      setUser(verifiedUser);
      return verifiedUser;
    } catch (error) {
      const known = isTemporaryFailure(error) ? readStoredUser() : null;
      if (known) {
        // The server is busy or waking up. The session stays, and the server still checks every request.
        setToken(currentToken);
        setUser(known);
        return known;
      }
      clearSession();
      return null;
    } finally {
      setAuthLoading(false);
    }
  }, [clearSession]);

  useEffect(() => {
    void Promise.resolve().then(fetchMe);
  }, [fetchMe]);

  useEffect(() => {
    const onStorage = (e) => {
      if (e.key === "netshare_token" || e.key === null) {
        void fetchMe();
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [fetchMe]);

  const login = useCallback((nextToken, nextUser) => {
    if (!nextToken || !nextUser || nextUser.isVerified !== true) {
      clearSession();
      return false;
    }
    localStorage.setItem("netshare_token", nextToken);
    localStorage.setItem("netshare_user", JSON.stringify(nextUser));
    setToken(nextToken);
    setUser(nextUser);
    return true;
  }, [clearSession]);

  const logout = useCallback(async () => {
    try {
      const currentToken = localStorage.getItem("netshare_token");
      if (currentToken) {
        await axiosInstance.post("/auth/logout");
      }
    } catch {
      // Best-effort server notification; client storage must always be cleared
    } finally {
      clearSession();
      window.location.href = "/login";
    }
  }, [clearSession]);

  return (
    <AuthContext.Provider value={{ user, token, login, logout, refreshUser: fetchMe, authLoading }}>
      {children}
    </AuthContext.Provider>
  );
};
