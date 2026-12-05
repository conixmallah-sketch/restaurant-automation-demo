import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';

/**
 * Single source of truth for the hidden staff portal base path.
 * Change this value to move all staff/admin/kitchen URLs in one place.
 */
export const STAFF_BASE_PATH = '/staff';

export function isStaffOrKitchenPath(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  return (
    normalized === STAFF_BASE_PATH ||
    normalized.startsWith(`${STAFF_BASE_PATH}/`) ||
    normalized === '/kitchen'
  );
}

interface RouterContextValue {
  pathname: string;
  search: string;
  navigate: (to: string, replace?: boolean) => void;
}

const RouterContext = createContext<RouterContextValue>({
  pathname: '/',
  search: '',
  navigate: () => {},
});

export function RouterProvider({ children }: { children: React.ReactNode }) {
  const [location, setLocation] = useState(() => ({
    pathname: window.location.pathname || '/',
    search: window.location.search || '',
  }));

  useEffect(() => {
    const onPopState = () => {
      setLocation({
        pathname: window.location.pathname || '/',
        search: window.location.search || '',
      });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((to: string, replace = false) => {
    const url = new URL(to, window.location.origin);
    if (replace) {
      window.history.replaceState(window.history.state, '', url.pathname + url.search);
    } else {
      window.history.pushState({ fromApp: true }, '', url.pathname + url.search);
    }
    setLocation({
      pathname: url.pathname || '/',
      search: url.search || '',
    });
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  return (
    <RouterContext.Provider value={{ pathname: location.pathname, search: location.search, navigate }}>
      {children}
    </RouterContext.Provider>
  );
}

export function useRouter() {
  return useContext(RouterContext);
}
