import health from '../api/health.js';

import adminNotifications from '../api/admin/notifications.js';
import adminSms from '../api/admin/sms.js';
import adminReports from '../api/admin/reports.js';
import adminSetRole from '../api/admin/setRole.js';
import adminUsers from '../api/admin/users.js';
import adminPlans from '../api/admin/plans.js';
import adminBilling from '../api/admin/billing.js';
import adminPrices from '../api/admin/prices.js';
import adminDaraja from '../api/admin/daraja.js';
import adminModes from '../api/admin/modes.js';
import platformStatus from '../api/platform/status.js';
import schoolLogins from '../api/school/logins.js';
import authLoginAttempt from '../api/auth/loginAttempt.js';

import billingCard from '../api/billing/card.js';
import novaChat from '../api/nova/chat.js';
import novaFeedback from '../api/nova/feedback.js';
import novaAdmin from '../api/nova/admin.js';
import platformNova from '../api/platform/nova.js';
import billingInitialize from '../api/billing/initialize.js';
import billingManage from '../api/billing/manage.js';
import billingPayments from '../api/billing/payments.js';
import billingStatus from '../api/billing/status.js';
import billingWebhook from '../api/billing/webhook.js';

import calendarEvents from '../api/calendar/events.js';
import calendarExport from '../api/calendar/export.js';
import calendarFeedToken from '../api/calendar/feedToken.js';
import calendarManage from '../api/calendar/manage.js';

import classLink from '../api/class/link.js';
import classSetLink from '../api/class/setLink.js';

import cronFeesSweep from '../api/cron/feesSweep.js';
import cronMpesaReconcile from '../api/cron/mpesaReconcile.js';
import cronNotificationsSweep from '../api/cron/notificationsSweep.js';
import cronSubscriptionSweep from '../api/cron/subscriptionSweep.js';

import darajaCallback from '../api/daraja/callback/[secret].js';
import darajaCredentials from '../api/daraja/credentials.js';

import feesAnnotate from '../api/fees/annotate.js';
import feesApproveReceipt from '../api/fees/approveReceipt.js';
import feesConfig from '../api/fees/config.js';
import feesGenerateInvoices from '../api/fees/generateInvoices.js';
import feesPost from '../api/fees/post.js';
import feesSummary from '../api/fees/summary.js';

import paymentsInitiate from '../api/payments/initiate.js';
import paymentsStatus from '../api/payments/status.js';

import sessionsManage from '../api/sessions/manage.js';

import studentApprove from '../api/student/approve.js';
import studentCheckin from '../api/student/checkin.js';
import studentReceipt from '../api/student/receipt.js';
import studentRemove from '../api/student/remove.js';
import studentUpdate from '../api/student/update.js';
import studentsBulk from '../api/students/bulk.js';
import studentsStaff from '../api/students/staff.js';
import studentsAdmission from '../api/students/admission.js';
import studentNumber from '../api/student/number.js';
import studentFixNumber from '../api/student/fixNumber.js';
import studentsScheduled from '../api/students/scheduled.js';
import studentsDuplicates from '../api/students/duplicates.js';
// 015Fixes / 05: Refused payments (one M-Pesa message, one use).
import studentsMpesa from '../api/students/mpesa.js';
import platformSetup from '../api/platform/setup.js';
import platformAdmin from '../api/platform/admin.js';
import cronScheduledBlocksSweep from '../api/cron/scheduledBlocksSweep.js';
import cronSmsDeliverySweep from '../api/cron/smsDeliverySweep.js';
import cronUsageCount from '../api/cron/usageCount.js';
import messagesSms from '../api/messages/sms.js';
import studentRequestCode from '../api/student/requestCode.js';
import studentResubmit from '../api/student/resubmit.js';
import studentVerifyCode from '../api/student/verifyCode.js';

import whatsappCampaign from '../api/whatsapp/campaign.js';
import whatsappUpload from '../api/whatsapp/upload.js';
import reportsAttachment from '../api/reports/attachment.js';
import reportsMine from '../api/reports/mine.js';
import reportsSubmit from '../api/reports/submit.js';
import publicBootstrap from '../api/public/bootstrap.js';
import studentRegister from '../api/student/register.js';

/**
 * The route table — Phase 12 D6.
 *
 * Vercel routed by filesystem convention: `api/fees/post.js` served
 * `/api/fees/post` with no configuration. Cloudflare Workers have a single
 * entry point, so the mapping that used to be implicit is written down here.
 *
 * Static imports rather than dynamic ones, deliberately. The bundler can then
 * see the whole graph and tree-shake it, and a typo in a path is a BUILD
 * failure rather than a 500 the first time somebody hits that endpoint.
 *
 * Hand-rolled rather than pulling in a router. There is one dynamic segment in
 * the entire surface, the codebase has no framework anywhere else, and a
 * dependency here would be larger than the code it replaced.
 */

/** Exact-match routes: pathname -> handler. */
export const STATIC_ROUTES = {
  '/api/health': health,

  '/api/admin/notifications': adminNotifications,
  '/api/admin/sms': adminSms,
  '/api/admin/reports': adminReports,
  '/api/admin/setRole': adminSetRole,
  '/api/admin/users': adminUsers,
  // 013Fixes / 07: plan settings (features, limits, card words).
  '/api/admin/plans': adminPlans,
  '/api/admin/billing': adminBilling,
  '/api/admin/prices': adminPrices,
  '/api/admin/daraja': adminDaraja,
  '/api/admin/modes': adminModes,
  '/api/platform/status': platformStatus,
  '/api/platform/setup': platformSetup,
  '/api/platform/admin': platformAdmin,
  // 013Fixes / 09: the school owner manages the school's logins.
  '/api/school/logins': schoolLogins,
  '/api/auth/loginAttempt': authLoginAttempt,

  '/api/billing/card': billingCard,
  '/api/nova/chat': novaChat,
  '/api/nova/feedback': novaFeedback,
  '/api/nova/admin': novaAdmin,
  '/api/platform/nova': platformNova,
  '/api/billing/initialize': billingInitialize,
  '/api/billing/manage': billingManage,
  '/api/billing/payments': billingPayments,
  '/api/billing/status': billingStatus,
  '/api/billing/webhook': billingWebhook,

  '/api/calendar/events': calendarEvents,
  '/api/calendar/export': calendarExport,
  '/api/calendar/feedToken': calendarFeedToken,
  '/api/calendar/manage': calendarManage,

  '/api/class/link': classLink,
  '/api/class/setLink': classSetLink,

  '/api/cron/feesSweep': cronFeesSweep,
  '/api/cron/mpesaReconcile': cronMpesaReconcile,
  '/api/cron/notificationsSweep': cronNotificationsSweep,
  '/api/cron/subscriptionSweep': cronSubscriptionSweep,

  '/api/daraja/credentials': darajaCredentials,

  '/api/fees/annotate': feesAnnotate,
  '/api/public/bootstrap': publicBootstrap,
  '/api/reports/attachment': reportsAttachment,
  '/api/reports/mine': reportsMine,
  '/api/reports/submit': reportsSubmit,
  '/api/fees/approveReceipt': feesApproveReceipt,
  '/api/fees/config': feesConfig,
  '/api/fees/generateInvoices': feesGenerateInvoices,
  '/api/fees/post': feesPost,
  '/api/fees/summary': feesSummary,

  '/api/payments/initiate': paymentsInitiate,
  '/api/payments/status': paymentsStatus,

  '/api/sessions/manage': sessionsManage,

  '/api/student/approve': studentApprove,
  '/api/student/register': studentRegister,
  '/api/student/checkin': studentCheckin,
  '/api/student/receipt': studentReceipt,
  '/api/student/remove': studentRemove,
  '/api/student/update': studentUpdate,
  // 003Fixes: bulk block / unblock / approve receipts / undo.
  '/api/students/bulk': studentsBulk,
  // 007Fixes / 07: mark registrations as staff, or back to students.
  '/api/students/staff': studentsStaff,
  // 008Fixes / 02-05: admission numbers.
  '/api/students/admission': studentsAdmission,
  '/api/student/number': studentNumber,
  // 009Fixes / 02: a student's one-time move to their real number.
  '/api/student/fixNumber': studentFixNumber,
  '/api/students/scheduled': studentsScheduled,
  // 003Fixes / 12: decline / merge / keep both / allow a retired number.
  '/api/students/duplicates': studentsDuplicates,
  '/api/students/mpesa': studentsMpesa,
  '/api/cron/scheduledBlocksSweep': cronScheduledBlocksSweep,
  // 008Fixes / 07: SMS.
  '/api/cron/smsDeliverySweep': cronSmsDeliverySweep,
  // 013Fixes / 11: the usage count (learners, sessions, logins) about once a day.
  '/api/cron/usageCount': cronUsageCount,
  '/api/messages/sms': messagesSms,
  '/api/student/requestCode': studentRequestCode,
  '/api/student/resubmit': studentResubmit,
  '/api/student/verifyCode': studentVerifyCode,

  '/api/whatsapp/campaign': whatsappCampaign,
  '/api/whatsapp/upload': whatsappUpload,
};

/**
 * The single dynamic route.
 *
 * `api/daraja/callback/[secret].js` — the segment is a 16-byte random token
 * stored with the Daraja credentials, and the handler compares it in constant
 * time. It is defence in depth behind the IP allowlist, because M-Pesa
 * callbacks carry no signature of any kind.
 */
const DYNAMIC_ROUTES = [
  {
    pattern: /^\/api\/daraja\/callback\/([^/]+)\/?$/,
    handler: darajaCallback,
    params: (match) => ({ secret: decodeURIComponent(match[1]) }),
  },
];

/**
 * @param {string} pathname
 * @returns {{handler: Function, params: object}|null}
 */
export function resolveRoute(pathname) {
  // A trailing slash is the same endpoint; Vercel treated it that way and
  // clients (and Safaricom's dashboard) are inconsistent about adding one.
  const normalised = pathname.length > 1 && pathname.endsWith('/')
    ? pathname.slice(0, -1)
    : pathname;

  const exact = STATIC_ROUTES[normalised];
  if (exact) return { handler: exact, params: {} };

  for (const route of DYNAMIC_ROUTES) {
    const match = route.pattern.exec(pathname);
    if (match) return { handler: route.handler, params: route.params(match) };
  }

  return null;
}

/** Which sweep each cron expression triggers — see worker/index.js. */
export const CRON_HANDLERS = {
  subscriptionSweep: cronSubscriptionSweep,
  feesSweep: cronFeesSweep,
  mpesaReconcile: cronMpesaReconcile,
  notificationsSweep: cronNotificationsSweep,
  scheduledBlocksSweep: cronScheduledBlocksSweep,
  smsDeliverySweep: cronSmsDeliverySweep,
  usageCount: cronUsageCount,
};
