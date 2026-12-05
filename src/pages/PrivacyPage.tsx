import React, { useEffect } from 'react';
import { ArrowLeft } from 'lucide-react';
import { useSettings } from '../context/SettingsContext';
import { useRouter } from '../lib/router';
import { OfflineBanner, ThemeToggle } from '../components/ui/Common';

export default function PrivacyPage() {
  const { settings, publicRestaurantName } = useSettings();
  const { navigate } = useRouter();

  const restaurantDisplayName = publicRestaurantName || 'this restaurant';

  useEffect(() => {
    const previousTitle = document.title;
    document.title = publicRestaurantName
      ? `Privacy Policy · ${publicRestaurantName}`
      : 'Privacy Policy · TableOrder';
    return () => {
      document.title = settings.name?.trim() || previousTitle || 'TableOrder';
    };
  }, [publicRestaurantName, settings.name]);

  const handleBack = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
      return;
    }
    e.preventDefault();
    const state = window.history.state as { fromApp?: boolean } | null;
    if (state?.fromApp && window.history.length > 1) {
      window.history.back();
    } else {
      navigate('/');
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-white dark:bg-black text-black dark:text-white">
      <OfflineBanner />

      <header className="sticky top-0 z-30 backdrop-blur-xl bg-white/85 dark:bg-black/85 border-b border-neutral-200/80 dark:border-neutral-800/80 pt-safe">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 py-3 flex items-center justify-between gap-3">
          <a
            href="/"
            onClick={handleBack}
            className="spring-transition min-h-[38px] px-3 rounded-full border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-95"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back</span>
          </a>

          <ThemeToggle compact />
        </div>
      </header>

      <main className="flex-1 w-full max-w-2xl mx-auto px-4 sm:px-6 py-8 sm:py-12">
        <article className="space-y-8">
          <header className="space-y-2 pb-6 border-b border-neutral-200 dark:border-neutral-800">
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight uppercase">
              PRIVACY POLICY
            </h1>
            <p className="text-xs sm:text-sm text-neutral-500 dark:text-neutral-400">
              Last updated: 5 December 2026
            </p>
          </header>

          <section className="space-y-2.5">
            <h2 className="text-base sm:text-lg font-semibold tracking-tight">
              Who we are
            </h2>
            <p className="text-sm sm:text-[15px] text-neutral-700 dark:text-neutral-300 leading-relaxed">
              This menu and ordering service is provided to guests of {restaurantDisplayName} (&ldquo;the Restaurant&rdquo;) by RAWCLOUD MANAGEMENT SYSTEM (&ldquo;RAWCLOUD&rdquo;, &ldquo;we&rdquo;, &ldquo;us&rdquo;), a business run by its founders Amit Mallah, Sujal and Nibir, which supplies and maintains the technology. Address: Tinsukia, Assam 786154, India.
            </p>
          </section>

          <section className="space-y-2.5">
            <h2 className="text-base sm:text-lg font-semibold tracking-tight">
              What information we collect
            </h2>
            <p className="text-sm sm:text-[15px] text-neutral-700 dark:text-neutral-300 leading-relaxed">
              Guests: table number, items ordered and notes you type, order times and status, waiter-call and bill requests (including whether you chose &ldquo;Pay at counter&rdquo; or &ldquo;Cash at table&rdquo;), ratings, tags and comments you submit, a coupon code if offered, and a random anonymous technical ID created automatically in your browser. We do not ask for your name, phone number, email, location or payment details, and we do not process payments in this app.
            </p>
            <p className="text-sm sm:text-[15px] text-neutral-700 dark:text-neutral-300 leading-relaxed">
              Staff: work email, role (owner or kitchen), and actions taken in the system.
            </p>
          </section>

          <section className="space-y-2.5">
            <h2 className="text-base sm:text-lg font-semibold tracking-tight">
              Why we use it
            </h2>
            <p className="text-sm sm:text-[15px] text-neutral-700 dark:text-neutral-300 leading-relaxed">
              To take, prepare and serve your order, show live order status, call a waiter, show the WiFi password to active guests, collect feedback, prepare daily sales summaries for the Restaurant, and keep the service secure and free from abuse.
            </p>
          </section>

          <section className="space-y-2.5">
            <h2 className="text-base sm:text-lg font-semibold tracking-tight">
              Reviews are public
            </h2>
            <p className="text-sm sm:text-[15px] text-neutral-700 dark:text-neutral-300 leading-relaxed">
              Ratings and comments may be shown on the menu page as &ldquo;Guest, Table N&rdquo;. Please do not write personal information in comments.
            </p>
          </section>

          <section className="space-y-2.5">
            <h2 className="text-base sm:text-lg font-semibold tracking-tight">
              Data stored on your device
            </h2>
            <p className="text-sm sm:text-[15px] text-neutral-700 dark:text-neutral-300 leading-relaxed">
              Your browser stores your cart, short cooldown timers, your theme choice and the anonymous session so the page works after a refresh. We do not use advertising or third-party tracking.
            </p>
          </section>

          <section className="space-y-2.5">
            <h2 className="text-base sm:text-lg font-semibold tracking-tight">
              Who we share it with
            </h2>
            <p className="text-sm sm:text-[15px] text-neutral-700 dark:text-neutral-300 leading-relaxed">
              We do not sell your data. Data is processed for us by Google Firebase (authentication, database and hosting), whose servers may be located outside India. The Restaurant&apos;s authorised staff can see orders and reviews. We may disclose information if required by law.
            </p>
          </section>

          <section className="space-y-2.5">
            <h2 className="text-base sm:text-lg font-semibold tracking-tight">
              How long we keep it
            </h2>
            <p className="text-sm sm:text-[15px] text-neutral-700 dark:text-neutral-300 leading-relaxed">
              Individual order records are deleted automatically after 7 days. Daily sales summaries contain no personal data and are kept for the Restaurant&apos;s accounts. Reviews are kept until the Restaurant removes them.
            </p>
          </section>

          <section className="space-y-2.5">
            <h2 className="text-base sm:text-lg font-semibold tracking-tight">
              Security
            </h2>
            <p className="text-sm sm:text-[15px] text-neutral-700 dark:text-neutral-300 leading-relaxed">
              Access is limited by role, staff must sign in, and database rules prevent guests from seeing other guests&apos; orders. No system is perfectly secure, and we cannot guarantee absolute security.
            </p>
          </section>

          <section className="space-y-2.5">
            <h2 className="text-base sm:text-lg font-semibold tracking-tight">
              Your rights
            </h2>
            <p className="text-sm sm:text-[15px] text-neutral-700 dark:text-neutral-300 leading-relaxed">
              You may ask to access, correct or erase your information, withdraw consent, or raise a complaint, as provided under applicable Indian law, including the Digital Personal Data Protection Act, 2023. We will respond within the time required by law and not later than 90 days. Because we do not collect your name or phone number, please tell us the table number, date and time of your order so we can find it.
            </p>
          </section>

          <section className="space-y-2.5">
            <h2 className="text-base sm:text-lg font-semibold tracking-tight">
              Children
            </h2>
            <p className="text-sm sm:text-[15px] text-neutral-700 dark:text-neutral-300 leading-relaxed">
              This service is not directed at children. We do not knowingly collect personal data from children.
            </p>
          </section>

          <section className="space-y-2.5">
            <h2 className="text-base sm:text-lg font-semibold tracking-tight">
              Changes
            </h2>
            <p className="text-sm sm:text-[15px] text-neutral-700 dark:text-neutral-300 leading-relaxed">
              We may update this policy and will change the date above.
            </p>
          </section>

          <section className="space-y-2.5 pt-2 border-t border-neutral-200 dark:border-neutral-800">
            <h2 className="text-base sm:text-lg font-semibold tracking-tight">
              Contact and grievance officer
            </h2>
            <div className="text-sm sm:text-[15px] text-neutral-700 dark:text-neutral-300 leading-relaxed space-y-1">
              <p>Grievance officer: Amit Mallah, RAWCLOUD MANAGEMENT SYSTEM</p>
              <p>
                Email:{' '}
                <a
                  href="mailto:rawcloudmanagements@gmail.com"
                  className="underline underline-offset-2 text-black dark:text-white hover:opacity-75 transition-opacity"
                >
                  rawcloudmanagements@gmail.com
                </a>
              </p>
              <p>
                Phone:{' '}
                <a
                  href="tel:8638209867"
                  className="underline underline-offset-2 text-black dark:text-white hover:opacity-75 transition-opacity tabular-nums"
                >
                  8638209867
                </a>
              </p>
              <p>Address: Tinsukia, Assam 786154, India</p>
            </div>
          </section>
        </article>
      </main>
    </div>
  );
}
