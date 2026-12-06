import { useCallback, useEffect, useState } from 'react';
import { APIProvider } from '@vis.gl/react-google-maps';
import { onIdTokenChanged, type User } from 'firebase/auth';
import { LogOut, Menu, X } from 'lucide-react';
import { AdminDashboard } from './components/AdminDashboard.tsx';
import { ComplaintWizard } from './components/ComplaintWizard.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { MyComplaintsView } from './components/MyComplaintsView.tsx';
import { TrackComplaintView } from './components/TrackComplaintView.tsx';
import { fetchApiHealth } from './lib/apiClient.ts';
import {
  auth,
  checkIsUserAdmin,
  ensureUserProfile,
  formatFirebaseAuthError,
  processRedirectSignIn,
  signInWithGoogle,
  signOutUser,
} from './lib/firebase.ts';

type ActiveTab = 'report' | 'track' | 'my' | 'admin';

const GOOGLE_MAPS_API_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined;

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('report');
  const [trackIdPrefill, setTrackIdPrefill] = useState<string | undefined>(undefined);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [user, setUser] = useState<User | null>(null);
  const [idToken, setIdToken] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [storageConfigured, setStorageConfigured] = useState<boolean | null>(null);
  const [aiConfigured, setAiConfigured] = useState<boolean | null>(null);
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);

  useEffect(() => {
    const handleQuota = () => setMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', handleQuota);
    return () => window.removeEventListener('gmp-quota-exceeded', handleQuota);
  }, []);

  useEffect(() => {
    fetchApiHealth()
      .then((res) => {
        if (res.ok && res.data) {
          setStorageConfigured(res.data.storage.configured);
          setAiConfigured(res.data.ai.configured);
        }
      })
      .catch(() => {
        // Non-fatal
      });
  }, []);

  useEffect(() => {
    let active = true;
    processRedirectSignIn().catch((err) => {
      if (active) {
        setAuthError(formatFirebaseAuthError(err));
      }
    });

    const unsubscribe = onIdTokenChanged(auth, async (currentUser) => {
      if (!active) return;
      setUser(currentUser);
      if (currentUser) {
        try {
          const [token, adminFlag] = await Promise.all([
            currentUser.getIdToken(),
            checkIsUserAdmin(currentUser),
          ]);
          if (!active) return;
          setIdToken(token);
          setIsAdmin(adminFlag);
          setAuthError(null);
          void ensureUserProfile(currentUser).catch(() => {});
        } catch {
          if (!active) return;
          setIdToken(null);
          setIsAdmin(false);
        }
      } else {
        setIdToken(null);
        setIsAdmin(false);
      }
      setAuthReady(true);
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const handleSignIn = useCallback(async () => {
    setAuthError(null);
    try {
      const signedIn = await signInWithGoogle();
      if (signedIn) {
        const token = await signedIn.getIdToken();
        setIdToken(token);
        setIsAdmin(await checkIsUserAdmin(signedIn));
      }
    } catch (err) {
      setAuthError(formatFirebaseAuthError(err));
    }
  }, []);

  const handleSignOut = async () => {
    await signOutUser();
    setIdToken(null);
    setIsAdmin(false);
    if (activeTab === 'admin') {
      setActiveTab('report');
    }
  };

  const navItems: Array<{ id: ActiveTab; label: string }> = [
    { id: 'report', label: 'Report Issue' },
    { id: 'track', label: 'Track' },
    { id: 'my', label: 'My Complaints' },
    { id: 'admin', label: 'Admin' },
  ];

  const appShell = (
    <div className="min-h-screen flex flex-col bg-[#F8F7FC] text-slate-900">
      {/* Google Maps Platform Demo Quota Notice (Case A) */}
      {mapsQuotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      {/* 3-Zone Top Navigation Bar */}
      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-md border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Single-line Brand Wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('report')}
            className="text-lg sm:text-xl font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Civic<span className="text-violet-700">Sense</span>
          </button>

          {/* Zone 2: Concise Navigation Links */}
          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer border-b-2 ${
                    active
                      ? 'text-violet-800 border-violet-700 font-semibold'
                      : 'border-transparent hover:text-slate-900'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Primary Account Action + Mobile Menu Toggle */}
          <div className="flex items-center gap-2 shrink-0">
            {!authReady ? (
              <span className="text-xs text-slate-400 whitespace-nowrap">Loading...</span>
            ) : user ? (
              <div className="flex items-center gap-2">
                <span className="hidden sm:inline text-xs font-medium text-slate-600 max-w-[140px] truncate">
                  {user.displayName || user.email}
                </span>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign Out</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void handleSignIn()}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-violet-700 text-white text-xs sm:text-sm font-medium hover:bg-violet-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Sign In
              </button>
            )}

            <button
              type="button"
              onClick={() => setMobileMenuOpen((o) => !o)}
              aria-label="Toggle navigation menu"
              className="md:hidden min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-slate-200 text-slate-700 cursor-pointer"
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>

        {/* Mobile Drawer Navigation */}
        {mobileMenuOpen && (
          <div className="md:hidden border-t border-slate-200 bg-white px-4 py-3 space-y-1">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`w-full min-h-[44px] px-3.5 py-2 rounded-xl text-left text-sm font-medium transition-colors cursor-pointer ${
                    active ? 'bg-violet-50 text-violet-900 font-semibold' : 'text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        )}
      </header>

      {/* Main Content */}
      <main className="flex-1 w-full px-4 sm:px-6 py-6 sm:py-10">
        {authError && (
          <div className="max-w-3xl mx-auto mb-6 p-3.5 rounded-xl bg-orange-50 border border-orange-200 text-xs sm:text-sm text-orange-900">
            {authError}
          </div>
        )}

        {activeTab === 'report' && (
          <div className="max-w-5xl mx-auto space-y-6">
            <div className="max-w-3xl mx-auto space-y-2">
              <h1 className="text-2xl sm:text-4xl font-bold tracking-tight text-slate-900 [text-wrap:balance]">
                Report local civic issues with exact location and verified tracking
              </h1>
              <p className="text-sm sm:text-base text-slate-600 max-w-2xl">
                Pin any street or neighborhood via GPS, interactive map, or manual entry, attach optional photo
                evidence, and follow live municipal resolution updates.
              </p>
            </div>

            <ComplaintWizard
              user={user}
              idToken={idToken}
              hasMapsKey={Boolean(GOOGLE_MAPS_API_KEY)}
              storageConfigured={storageConfigured}
              onRequireSignIn={handleSignIn}
              onTrackCreated={(tid) => {
                setTrackIdPrefill(tid);
                setActiveTab('track');
              }}
              onGoMyComplaints={() => setActiveTab('my')}
            />
          </div>
        )}

        {activeTab === 'track' && <TrackComplaintView initialTrackingId={trackIdPrefill} />}

        {activeTab === 'my' && (
          <MyComplaintsView
            user={user}
            onRequireSignIn={handleSignIn}
            onReportNew={() => setActiveTab('report')}
          />
        )}

        {activeTab === 'admin' && (
          <AdminDashboard
            user={user}
            isAdmin={isAdmin}
            hasMapsKey={Boolean(GOOGLE_MAPS_API_KEY)}
            aiConfigured={aiConfigured}
            onRequireSignIn={handleSignIn}
          />
        )}
      </main>

      <footer className="border-t border-slate-200 bg-white py-5 px-4 sm:px-6">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500">
          <span>CivicSense Municipal Complaint &amp; Triage Platform</span>
          <span>Clean civic reporting · Private citizen records protected</span>
        </div>
      </footer>
    </div>
  );

  return (
    <ErrorBoundary>
      {GOOGLE_MAPS_API_KEY ? (
        <APIProvider apiKey={GOOGLE_MAPS_API_KEY} libraries={['marker', 'places']} language="en">
          {appShell}
        </APIProvider>
      ) : (
        appShell
      )}
    </ErrorBoundary>
  );
}
