import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import path from 'path'
import { execSync } from 'node:child_process'
import { visualizer } from 'rollup-plugin-visualizer'
import { sentryPlugins } from './scripts/sentryBuild.js'

// https://vitejs.dev/config/
/**
 * Local development: the API is the Cloudflare Worker (`wrangler dev`, port
 * 8787); the pages are served by Vite. Without this proxy every /api/* call
 * from the dev server hit Vite itself and failed with a 404 — and since Phase
 * 13 / 08 the public pages (flags, sessions, registration) use the API too.
 * `npm run dev` starts both (scripts/dev.js).
 */
const API_TARGET = process.env.DEV_API_URL ?? 'http://127.0.0.1:8787';
const apiProxy = { '/api': { target: API_TARGET, changeOrigin: false } };

/**
 * Which commit and branch a build came from — 002Fixes / 01, for the Sentry
 * release name. Workers Builds injects WORKERS_CI_COMMIT_SHA and
 * WORKERS_CI_BRANCH at build time; a local build asks git, and an export with
 * neither simply has no commit in its release name.
 */
function buildCommit() {
  if (process.env.WORKERS_CI_COMMIT_SHA) return process.env.WORKERS_CI_COMMIT_SHA.slice(0, 7);
  try {
    return execSync('git rev-parse --short=7 HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return '';
  }
}

const COMMIT = buildCommit();

export default defineConfig({
  define: {
    'import.meta.env.VITE_APP_COMMIT': JSON.stringify(COMMIT),
    'import.meta.env.VITE_APP_BRANCH': JSON.stringify(process.env.WORKERS_CI_BRANCH ?? ''),
  },
  server: { proxy: apiProxy },
  preview: { proxy: apiProxy },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        name: 'Online Tutoring Platform',
        short_name: 'Tutoring',
        description: 'Student Registration & Zoom Class Access',
        theme_color: '#667eea',
        background_color: '#ffffff',
        display: 'standalone',
        icons: [
          {
            src: '/icon-192x192.png',
            sizes: '192x192',
            type: 'image/png'
          },
          {
            src: '/icon-512x512.png',
            sizes: '512x512',
            type: 'image/png'
          }
        ]
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg}'],
        // Phase 13 / 08 C6: the service worker used to PRECACHE every chunk on
        // a visitor's first load — ~800 KB gz, including Firebase, the PDF
        // tools and every staff screen — on students' phones, on mobile data,
        // for pages they never open. Staff-only and on-demand chunks are now
        // cached the first time they are actually used (runtime rule below).
        globIgnores: [
          '**/vendor-firebase*.js', '**/app-*.js', '**/analytics-*.js',
          '**/StaffShell-*.js', '**/staffDashboard-*.js', '**/staffBilling-*.js', '**/LoginPage-*.js', '**/SuperadminPage-*.js',
          // 001Fixes: the lazy session editor and student drawer are staff-only too.
          '**/SessionEditor-*.js', '**/StudentDrawer-*.js',
          // 002Fixes / 08: the lazy pending-approvals panel is staff-only too.
          '**/PendingApprovalsPanel-*.js',
          '**/AuthContext-*.js', '**/BillingContext-*.js', '**/DashboardPage-*.js', '**/BillingPage-*.js',
          '**/AuditLogViewer-*.js', '**/UserManager-*.js', '**/ReportsInbox-*.js', '**/NotificationsSettingsCard-*.js',
          '**/HelpFeedbackModal-*.js', '**/HelpFeedbackButton-*.js', '**/compressImage*.js',
          '**/CalendarPanel-*.js', '**/WhatsAppPanel-*.js', '**/FeesTab-*.js', '**/NotesTab-*.js',
          // 007Fixes / 03: the dashboard's lazy tabs are staff-only too.
          '**/ApprovalsTab-*.js', '**/FeesOverviewTab-*.js', '**/WhatsAppTab-*.js', '**/CalendarTab-*.js',
          '**/SetupTab-*.js', '**/StaffTab-*.js', '**/StudentsTab-*.js',
          // 007Fixes / 03: staff-only chunks added in 003–006Fixes that were never
          // listed here, so every student's phone pre-downloaded them (~22 KB gz).
          // Found by the precache check in scripts/checkBundleSize.js, which now
          // fails the build if a staff-only chunk is precached again.
          '**/tiers-*.js', '**/students-*.js', '**/Skeleton-*.js', '**/SelectionBar-*.js',
          '**/ScheduledPanel-*.js', '**/reports-*.js', '**/RecentActionsPanel-*.js', '**/receiptAmount-*.js',
          '**/Modal-*.js', '**/DuplicatesPanel-*.js', '**/DuplicatePair-*.js', '**/BulkDeleteModal-*.js',
          '**/BulkActionModal-*.js', '**/ApprovePaymentModal-*.js',
          // Shared staff-only chunks split out once the tabs became lazy (007Fixes / 03).
          '**/TierGate-*.js', '**/ProtectedRoute-*.js',
          // 007Fixes / 09: the "Mark as staff" confirmation.
          '**/MarkStaffDialog-*.js',
          // 007Fixes / 10: the wa.me link builder, now shared by the Staff and
          // WhatsApp tabs (split into its own staff-only chunk).
          '**/waLink-*.js',
          // 008Fixes / 05: the teacher's number, "Allow again" and waiting-codes
          // pieces, and their service (src/services/api/admission.js).
          '**/AdmissionActions-*.js', '**/WaitingCodesPanel-*.js', '**/admission-*.js',
          // 008Fixes / 08–10: the SMS setup, composer and their service.
          '**/MessagesArea-*.js', '**/SmsComposer-*.js', '**/StaffSmsModal-*.js', '**/SmsCostCard-*.js', '**/adminSms-*.js', '**/MessageBox-*.js', '**/messageTemplate-*.js',
          // 009Fixes / 04: the teacher's "Numbers changed by students".
          '**/NumberFixesPanel-*.js', '**/smsText-*.js', '**/sms-*.js',
          // 013Fixes / 07: the superadmin plan editor, the plan map's chunk and the admin calls.
          '**/PlanSettings-*.js', '**/plans-*.js', '**/admin-*.js',
          // 013Fixes / 10: the owner's logins card and its service.
          '**/LoginsCard-*.js', '**/logins-*.js',
          // 013Fixes / 12: the usage bars, notice and their levels (staff screens only).
          '**/usageLevels-*.js', '**/UsageBars-*.js', '**/UsageNotice-*.js',
          // 013Fixes / 16: the superadmin SMS units card.
          '**/SmsUnitsCard-*.js',
          // 017Fixes: the renewal rule and the payment confirmation (staff billing).
          '**/renewal-*.js', '**/PaymentResult-*.js',
          // 019Fixes: the school's card and its expiry notice.
          '**/CardPanel-*.js', '**/CardExpiryNotice-*.js', '**/cardExpiry-*.js',
          // 013Fixes / 18: the superadmin billing settings card (and its API calls).
          '**/BillingSettings-*.js',
          '**/adminBilling-*.js',
          // 013Fixes / 19: "Your plan expires on …" (shared by the billing page and Start trial).
          '**/planEnd-*.js',
          // 013Fixes / 21: the payments lists (staff only).
          '**/PaymentHistory-*.js',
          '**/SchoolPayments-*.js',
          '**/paymentFormat-*.js',
          // 013Fixes / 22b: plan feature and limit names (Plans and the account card).
          '**/planLabels-*.js',
          // 013Fixes / 26: the price form (superadmin).
          '**/PriceSettings-*.js',
          '**/adminPrices-*.js',
          // 013Fixes / 30: the M-Pesa card (superadmin).
          '**/MpesaCard-*.js',
          '**/ModesCard-*.js',
          '**/adminDaraja-*.js',
          // 015Fixes / 04: "Approve anyway" and the no-code flag (staff only).
          '**/SharedApprovalModal-*.js',
          '**/NoCodeFlag-*.js',
          // 015Fixes / 05: the Refused payments panel (staff only).
          '**/RefusedPaymentsPanel-*.js',
          '**/jspdf*.js', '**/html2canvas*.js', '**/index.es-*.js', '**/purify.es-*.js',
          '**/stats.html', '**/stats.json',
          // 021Fixes / 05: Nova's panel, and the small modules its launcher split out
          // of the dashboard chunk (the plan hook, tab list and help draft).
          '**/NovaPanel-*.js', '**/usePlan-*.js', '**/dashboardTabs-*.js', '**/reportDraft-*.js',
          // 021Fixes / 06: the roster search, now shared by the dashboard and Nova's cards.
          '**/studentSearch-*.js',
          // 021Fixes / 07: the superadmin's Nova tab and its calls.
          '**/NovaCard-*.js', '**/novaAdmin-*.js',
        ],
        runtimeCaching: [
          {
            // Hashed chunks never change, so the first fetch is cached for good.
            urlPattern: ({ url }) => url.origin === self.location.origin && url.pathname.startsWith('/assets/'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'app-chunks',
              expiration: { maxEntries: 120, maxAgeSeconds: 60 * 60 * 24 * 60 },
              cacheableResponse: { statuses: [200] },
            },
          },
          {
            urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-cache',
              expiration: {
                maxEntries: 10,
                maxAgeSeconds: 60 * 60 * 24 * 365 // 1 year
              },
              cacheableResponse: {
                statuses: [0, 200]
              }
            }
          }
        ]
      }
    }),
    // Phase 13 / 01 D3 — bundle composition report. Only when ANALYZE=1, so a
    // normal build is unchanged: `ANALYZE=1 npm run build:quiet` writes
    // dist/stats.html (treemap) and dist/stats.json (raw data).
    ...(process.env.ANALYZE === '1'
      ? [
          visualizer({ filename: 'dist/stats.html', gzipSize: true, brotliSize: true, template: 'treemap' }),
          visualizer({ filename: 'dist/stats.json', gzipSize: true, template: 'raw-data' }),
        ]
      : []),
    // 002Fixes / 10 — source maps to Sentry, only when Workers Builds has the
    // SENTRY_AUTH_TOKEN build secret. Last, as Sentry's plugin requires.
    ...sentryPlugins(process.env, COMMIT),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@features': path.resolve(__dirname, './src/features'),
      '@shared': path.resolve(__dirname, './src/shared'),
      '@services': path.resolve(__dirname, './src/services'),
      '@utils': path.resolve(__dirname, './src/shared/utils'),
      '@hooks': path.resolve(__dirname, './src/shared/hooks'),
      '@components': path.resolve(__dirname, './src/shared/components'),
    }
  },
  build: {
    // 'hidden' emits source maps but omits the //# sourceMappingURL comment, so
    // they are never served to a browser or discoverable from the bundle. CI
    // uploads them to Sentry and then deletes them from dist/ before deploy —
    // readable stack traces in Sentry, nothing public. Phase 01 D8.
    sourcemap: 'hidden',
    rollupOptions: {
      output: {
        // A function, not a map: with a map, a module's dependencies are
        // pulled into its chunk, so the small Firebase core (app, util,
        // component) landed inside the Auth+Firestore chunk and anything
        // needing only the app — analytics — loaded all of it.
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (/[\/]node_modules[\/](react|react-dom|react-router|react-router-dom|scheduler)[\/]/.test(id)) return 'vendor-react';
          if (/[\/]@firebase[\/](auth|firestore)[\/]|[\/]firebase[\/](auth|firestore)[\/]/.test(id)) return 'vendor-firebase';
          if (/[\/]@firebase[\/](app|util|component|logger)[\/]|[\/]firebase[\/]app[\/]|[\/]idb[\/]/.test(id)) return 'vendor-firebase-core';
          if (/[\/]node_modules[\/](react-hook-form|zod)[\/]/.test(id)) return 'vendor-forms';
          // framer-motion is deliberately NOT forced into a chunk (Phase 13 / 08
          // A4): LazyMotion keeps the small `m` core in the boot set and the
          // animation engine (domAnimation) in its own async chunk; a manual
          // chunk would drag the whole engine back into the eager bundle.
          return undefined;
        },
      }
    },
    chunkSizeWarningLimit: 1000,
  }
})
