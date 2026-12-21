import { useCallback } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

const PARAM = "details";

/**
 * State of the Details drawer, kept in the address as ?details=<section>.
 * A link can therefore open the drawer on one section, and the Back button closes it.
 *
 *   const { section, isOpen, open, close } = useDetailsDrawer();
 */
export function useDetailsDrawer() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const section = params.get(PARAM);
  const openedHere = location.state?.detailsDrawer === true;

  const open = useCallback((next = "all") => {
    setParams((previous) => {
      const updated = new URLSearchParams(previous);
      updated.set(PARAM, next);
      return updated;
      // Moving to another section while open does not add a second history entry.
    }, { replace: section !== null, state: { ...location.state, detailsDrawer: section === null || openedHere }, preventScrollReset: true });
  }, [setParams, section, location.state, openedHere]);

  const close = useCallback(() => {
    // Opened from this page: go back, so no extra step stays in the history. Opened from a link: only drop the parameter.
    if (openedHere) {
      navigate(-1);
      return;
    }
    setParams((previous) => {
      const updated = new URLSearchParams(previous);
      updated.delete(PARAM);
      return updated;
    }, { replace: true, preventScrollReset: true });
  }, [navigate, openedHere, setParams]);

  return { section, isOpen: section !== null, open, close };
}
