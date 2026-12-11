import { useState } from 'react';
import { Link } from 'react-router-dom';
import { effectiveApprovalStatus } from '@shared/utils/studentState';
import { resolveBlockReason } from '@utils/blockReason';
import { toDate } from '@utils/dates';
import { phoneForms } from '@features/dashboard/search/studentSearch';
import { getRoster, getStudentOpener } from '../roster/rosterBridge';
import { rosterRecords, countFor } from '../roster/rosterView';

/**
 * Student and count cards — 021Fixes / 06. Drawn here, from the roster the
 * dashboard already holds; the server only said which token and which
 * field. Only fields the dashboard already shows this teacher, by plan:
 * balances need the fees feature and fees switched on; the admission number
 * needs admission numbers switched on; the phone is masked unless asked for.
 */
const NO_ROSTER = 'Open the Students tab and ask me again: I can see your students there.';
const LOADING = 'Your students are still loading. Ask me again in a moment.';
const PICK_LIMIT = 5;

const kes = (n) => `KES ${Number(n).toLocaleString('en-US')}`;
const day = (value) => {
  const d = toDate(value);
  return d ? new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Nairobi' }).format(d) : null;
};
/** "0711000001", and "07•• ••• 001" masked. */
function phoneText(phone, show) {
  const local = phoneForms(phone).find((f) => f.startsWith('0')) ?? String(phone ?? '');
  if (!local) return null;
  return show ? local : `${local.slice(0, 2)}•• ••• ${local.slice(-3)}`;
}
const sessionName = (roster, id) => (roster.sessions ?? []).find((d) => d.id === id)?.name ?? id;
const placeLine = (roster, record) => [sessionName(roster, record.session), record.student.class].filter(Boolean).join(' · ');

function rosterState() {
  const roster = getRoster();
  if (!roster) return { line: NO_ROSTER };
  if (roster.loading) return { line: LOADING };
  return { roster };
}

function statusLine(s, feesOn) {
  const approval = effectiveApprovalStatus(s);
  if (approval === 'pending') return 'Waiting for approval';
  if (approval === 'rejected') return 'Rejected';
  const block = resolveBlockReason(s, { feesEnabled: feesOn });
  if (block.blocked) {
    if (block.customReason) return `Blocked: ${block.customReason}`;
    return block.balanceLine ? 'Blocked: fees not paid' : 'Blocked (no reason given)';
  }
  return 'Approved, not blocked';
}

export function StudentCard({ record, roster, focus, ctx }) {
  const s = record.student;
  const feesOn = ctx?.plan?.features?.fees === true && ctx?.flags?.['fees.enabled'] === true;
  const numbersOn = ctx?.flags?.['checkin.admissionNumbers'] === true;
  const number = s.staff === true ? (s.staffNumber ? `Staff no. S-${s.staffNumber}` : null) : (s.admissionNumber ? `Admission no. ${s.admissionNumber}` : null);
  const balance = Number(s.feeBalance);
  const paidOn = day(s.lastPaymentAt);
  const scheduled = s.scheduledBlock?.atMs ? day(s.scheduledBlock.atMs) : null;
  const phone = phoneText(s.parentPhone ?? s.id, focus === 'phone');
  const open = getStudentOpener();
  const row = (key, text) => <li key={key} className={focus === key ? 'nova-focus' : undefined}>{text}</li>;
  return (
    <div className="nova-student">
      <strong>{s.studentName}{s.staff === true ? ' · Staff' : ''}</strong>
      <ul className="nova-fields">
        {row('place', placeLine(roster, record))}
        {row('status', statusLine(s, feesOn))}
        {scheduled && row('scheduled', `Block scheduled for ${scheduled}`)}
        {numbersOn && number && row('admission', number)}
        {feesOn && s.staff !== true && row('fees', Number.isFinite(balance) && balance > 0 ? `Balance: ${kes(balance)}` : balance < 0 ? `In credit: ${kes(-balance)}` : 'Balance: nothing owed')}
        {feesOn && s.staff !== true && paidOn && row('paid', `Last payment: ${paidOn}`)}
        {phone && row('phone', phone)}
      </ul>
      {open && <button type="button" className="btn btn-sm btn-outline-primary" onClick={() => open({ ...s, __session: record.session })}>Open</button>}
    </div>
  );
}

/** One name, several students: ask, never guess. */
function PickStudent({ records, roster, focus, ctx, typed }) {
  const [picked, setPicked] = useState(null);
  const chosen = records.find((r) => r.key === picked);
  if (chosen) return <StudentCard record={chosen} roster={roster} focus={focus} ctx={ctx} />;
  return (
    <div className="nova-student">
      <p className="nova-text">{records.length} students match {typed}. Which one do you mean?</p>
      <div className="nova-chips" role="group" aria-label="Which student">
        {records.slice(0, PICK_LIMIT).map((r) => (
          <button key={r.key} type="button" className="nova-chip" onClick={() => setPicked(r.key)}>
            {[r.student.studentName, placeLine(roster, r)].join(' · ')}
          </button>
        ))}
      </div>
      {records.length > PICK_LIMIT && <p className="nova-thanks">…and {records.length - PICK_LIMIT} more. Add the surname to narrow it down.</p>}
    </div>
  );
}

export function StudentReply({ reply, map, ctx }) {
  const { roster, line } = rosterState();
  if (!roster) return <p className="nova-note">{line}</p>;
  const byKey = new Map(rosterRecords(roster).all.map((r) => [r.key, r]));
  return (reply.students ?? []).map((token) => {
    const entry = map?.[token];
    const found = (entry?.keys ?? []).map((k) => byKey.get(k)).filter(Boolean);
    if (!found.length) {
      const typed = entry?.typed ?? '';
      const text = /^[+\d\s-]+$/.test(typed) ? "I couldn't find a student with that number." : `I couldn't find ${typed || 'that student'} on your dashboard.`;
      return <p key={token} className="nova-note">{text}</p>;
    }
    return found.length > 1
      ? <PickStudent key={token} records={found} roster={roster} focus={reply.focus} ctx={ctx} typed={entry.typed} />
      : <StudentCard key={token} record={found[0]} roster={roster} focus={reply.focus} ctx={ctx} />;
  });
}

// [one, many, none]
const COUNT_WORDS = {
  owing: ['student owes fees', 'students owe fees', 'No students owe fees right now.'],
  blocked: ['student is blocked', 'students are blocked', 'No students are blocked right now.'],
  scheduled: ['student has a block scheduled', 'students have a block scheduled', 'No blocks are scheduled right now.'],
  duplicates: ['student is in a possible duplicate', 'students are in possible duplicates', 'No possible duplicates right now.'],
  rejected: ['student was rejected', 'students were rejected', 'No rejected students right now.'],
  waiting: ['student is waiting for approval', 'students are waiting for approval', 'No students are waiting for approval right now.'],
  staff: ['staff member', 'staff members', 'No staff on your dashboard yet.'],
  all: ['student', 'students', 'No students on your dashboard yet.'],
};

export function CountReply({ reply }) {
  const { roster, line } = rosterState();
  if (!roster) return <p className="nova-note">{line}</p>;
  const status = reply.count?.status;
  const c = countFor(status, roster);
  const words = COUNT_WORDS[status];
  if (!c || !words) return null;
  if (c.n === 0) return <p className="nova-count">{words[2]}</p>;
  const names = c.names.filter(Boolean);
  const label = `${c.n} ${c.n === 1 ? words[0] : words[1]}`;
  return (
    <div className="nova-count">
      <p className="nova-text"><strong>{status === 'all' || status === 'staff' ? `You have ${label}.` : `${label}.`}</strong></p>
      {names.length > 0 && <p className="nova-text">{names.join(', ')}{c.n > names.length ? ` and ${c.n - names.length} more` : ''}.</p>}
      <Link to={c.href} className="nova-link">Show them</Link>
    </div>
  );
}
