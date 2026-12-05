import React, { useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import { STAFF_BASE_PATH, useRouter } from '../lib/router';
import { NoAccessScreen, StaffLoginForm } from '../components/staff/StaffAccessGate';

export default function StaffLoginPage() {
  const { user, authReady, staffRole, staffLoading } = useAuth();
  const { navigate, search } = useRouter();

  useEffect(() => {
    if (!authReady || staffLoading) return;
    if (user && !user.isAnonymous && staffRole) {
      const params = new URLSearchParams(search);
      const nextTarget = params.get('to');

      if (nextTarget === 'kitchen' || staffRole === 'kitchen') {
        navigate(`${STAFF_BASE_PATH}/kitchen`, true);
      } else if (staffRole === 'owner') {
        navigate(`${STAFF_BASE_PATH}/admin`, true);
      }
    }
  }, [user, authReady, staffRole, staffLoading, navigate, search]);

  if (!authReady || staffLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-white dark:bg-black text-black dark:text-white fade-enter">
        <p className="text-sm text-neutral-500">Checking access...</p>
      </div>
    );
  }

  if (user && !user.isAnonymous && !staffRole) {
    return <NoAccessScreen />;
  }

  return <StaffLoginForm />;
}
