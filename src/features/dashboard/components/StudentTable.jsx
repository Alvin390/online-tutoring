import { useState, useRef, useMemo, useEffect, useCallback, lazy, Suspense } from 'react';
import { AnimatePresence } from 'framer-motion';
import StudentRow from './StudentRow';
import TablePager from './TablePager';
import BlockForm from './block/BlockForm';
import { useBlockWhen } from '../bulk/useBlockWhen';
import { formatWhen } from '../bulk/scheduleTime';
import { useOptionalToast } from '@/context/ToastContext';
import { PAGE_SIZE, readStoredPage, writeStoredPage } from '../search/pageStorage';
import Modal from '@components/ui/Modal';
import { SkeletonTable } from '@components/ui/Skeleton';
import { postLedgerEntry } from '@services/api/fees';
import logger from '@utils/logger';
import { useFlag } from '@shared/config/FlagsContext';
import { usePlan } from '@features/billing/hooks/usePlan';
import SubjectPicker from '@features/registration/components/SubjectPicker';
import { subjectsForClass, parseSubjects, joinSubjects } from '@shared/constants/subjects';
import { visibleColumns } from './table/studentColumns';
import { useTableLayout } from './table/useTableLayout';
import { useIsWide } from './table/useIsWide';
import ColumnResizer from './table/ColumnResizer';
import ColumnChooser from './table/ColumnChooser';

// 007Fixes / 05: true once the table has been shown in this visit (see `paged`).
let tableShownBefore = false;

// 003Fixes / 03: loaded on the first tick, prefetched when the browser is idle
// or the pointer reaches the table. Once loaded it is rendered directly, not
// through lazy(): a lazy component suspends on its first render, and React
// holds a revealed Suspense boundary back ~300 ms (measured in Chromium).
let LoadedSelectionBar = null;
const loadSelectionBar = () => import('./SelectionBar').then((mod) => {
  LoadedSelectionBar = mod.default;
  return mod;
});
const LazySelectionBar = lazy(loadSelectionBar);
const NO_SELECTION = { key: undefined, keys: new Set(), all: false, anchor: null };

function SelectionBarSlot(props) {
  const Bar = LoadedSelectionBar ?? LazySelectionBar;
  return <Bar {...props} />;
}

export default function StudentTable({
  session,
  // Phase 14: the session document — its classes and their subjects.
  sessionDoc = null,
  students,
  onDelete,
  onEdit,
  onView,
  onExport,
  onBlock,
  onUnblock,
  onApprove,
  onDecline,
  loading,
  // 001Fixes / 04: search terms to highlight, and the session's full count
  // when `students` is a filtered subset ("12 of 70").
  terms,
  totalCount,
  // 001Fixes / 06, the all-sessions view: rows from several sessions, each
  // tagged `__session` / `__key`. Every action goes to the ROW'S session.
  sessionNames = null,
  sessionDocs = null,
  showSessions = false,
  // 003Fixes / 02: what the rows are a page OF (session, search, filters,
  // sort). A new key starts again at page 1; the same key restores the page.
  pageKey = null,
  // 003Fixes / 03: which bulk action the selection bar offers (the panel
  // decides from the status filter), and what runs it (phase 05 onwards).
  bulkAction = 'block',
  onBulkAction = null,
  bulkBusy = false,
  // 003Fixes / 05: a dialog the panel has open (bulk modal, Recent actions).
  // The bar hides meanwhile: portalled to <body> on phones, it would sit
  // above a dialog rendered inside the dashboard's transformed containers.
  suspendBar = false,
  // 003Fixes / 08: take one student out of their scheduled block (row tag).
  onCancelSchedule = null,
  // 007Fixes / 09: mark people as staff (the frame confirms and marks).
  // Called with [{ session, phone, name, balance }] and, from the selection
  // bar, a callback that clears the selection.
  onMarkStaff = null,
}) {
  // The session a row belongs to, and a key unique across sessions (one phone
  // can be registered in two). Outside the all-sessions view these are simply
  // the open session and the phone.
  const rowSession = (student) => student?.__session ?? session;
  const rowKey = (student) => student?.__key ?? student?.id;
  const asPerson = (student) => ({
    session: rowSession(student),
    phone: student.id,
    name: student.studentName ?? '',
    balance: Math.max(0, Number(student.feeBalance) || 0),
  });
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showBlockModal, setShowBlockModal] = useState(false);
  const [selectedStudent, setSelectedStudent] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [blocking, setBlocking] = useState(false);
  const [editForm, setEditForm] = useState({});
  // 015Fixes / 03: who already used the M-Pesa message the teacher typed.
  const [sharedNote, setSharedNote] = useState(null);
  const [blockReason, setBlockReason] = useState('');
  /**
   * Phase 13 / 04 D5. A fee block posts a ledger charge through /api/fees/post,
   * which needs the fees feature ON and the Silver tier. It used to be the
   * default for everyone — a Bronze teacher's block failed with 403, and with
   * fees off a charge was still posted silently. Now the fee option is the
   * default only when it can actually work; otherwise it is shown disabled.
   */
  // 011Fixes / 01: the columns, from one list and this device's layout.
  const numbersOn = useFlag('checkin.admissionNumbers');
  const { layout, setWidth, resetWidth, setHidden, reset } = useTableLayout();
  const columns = useMemo(() => visibleColumns(layout, { numbersOn }), [layout, numbersOn]);
  // The same array while only widths change, so a resize never re-renders the rows.
  const idsKey = columns.map((c) => c.id).join(',');
  const columnIds = useMemo(() => idsKey.split(','), [idsKey]);
  // 011Fixes / 02: fixed, resizable widths on laptop and tablet; phones as before.
  const wide = useIsWide();
  const tableWidth = useMemo(() => columns.reduce((n, c) => n + c.currentWidth, 0), [columns]);

  const feesFlag = useFlag('fees.enabled');
  // 013Fixes / 00: fee blocks are the SCHOOL plan's `feeBlocks` feature.
  const plan = usePlan();
  const feesUsable = feesFlag && plan.has('feeBlocks');
  // 013Fixes / 03: scheduling a block is the plan's `scheduledBlocks` (Silver and up).
  const schedulesUsable = plan.has('scheduledBlocks');
  // 013Fixes / 05: money in the rows only with fees on and in the plan.
  const moneyShown = feesFlag && plan.has('fees');
  const defaultBlockKind = feesUsable ? 'fees' : 'other';

  // 'fees' posts a ledger charge and lets the student clear it by M-Pesa;
  // 'other' is the free-text block that existed before.
  const [blockKind, setBlockKind] = useState(defaultBlockKind);

  /**
   * Pages of PAGE_SIZE rows — 003Fixes / 02, replacing the Phase 13 / 08 row
   * virtualiser. The rows are already in memory (the dashboard's listeners),
   * so a page change is a slice: no request, and only this table re-renders.
   *
   * The page is kept against `pageKey`; a different key reads as page 1
   * without an effect, so there is never a frame showing the old page. Live
   * data that shrinks the list pulls the page back to the new last page;
   * growth leaves the teacher where they are.
   */
  const tableRef = useRef(null);
  const [pageState, setPageState] = useState(() => readStoredPage(pageKey));
  // 007Fixes / 05: the rows' staggered entrance plays once per visit. Coming
  // back to the Students tab remounts the table; the rows then show at once,
  // so a tab change feels instant.
  const [paged, setPaged] = useState(() => tableShownBefore);
  useEffect(() => { tableShownBefore = true; }, []);
  const pageCount = Math.max(1, Math.ceil(students.length / PAGE_SIZE));
  const page = Math.min(pageState.key === pageKey ? pageState.page : 0, pageCount - 1);
  const start = page * PAGE_SIZE;
  const pageRows = useMemo(() => students.slice(start, start + PAGE_SIZE), [students, start]);

  useEffect(() => {
    writeStoredPage(pageKey, page);
  }, [pageKey, page]);

  const goToPage = useCallback((next) => {
    setPageState({ key: pageKey, page: next });
    // Rows animate in once, on arrival; paging should feel instant.
    setPaged(true);
    // Keep the teacher where they are, unless the table's top has scrolled
    // out of view above — then bring it back, under the sticky header.
    requestAnimationFrame(() => {
      const el = tableRef.current;
      if (!el) return;
      const header = document.querySelector('.dashboard-header')?.offsetHeight ?? 0;
      const top = el.getBoundingClientRect().top;
      if (top < header) window.scrollTo({ top: window.scrollY + top - header - 8 });
    });
  }, [pageKey]);
  /**
   * Selection — 003Fixes / 03. Kept against `pageKey` like the page, so any
   * change to the search, a filter, the sort or the scope clears it (a bulk
   * action must never reach rows the teacher can no longer see); kept across
   * page changes. `all` means "every student matching the filters" without
   * building a set of them. Live data: a selected student who leaves the list
   * simply stops counting.
   */
  const [selection, setSelection] = useState(NO_SELECTION);
  const sel = useMemo(
    () => (selection.key === pageKey ? selection : { ...NO_SELECTION, key: pageKey }),
    [selection, pageKey]
  );
  const selectedRows = useMemo(
    () => (sel.all ? students : sel.keys.size ? students.filter((s) => sel.keys.has(rowKey(s))) : []),
    [sel, students]
  );
  const pageKeys = useMemo(() => pageRows.map(rowKey), [pageRows]);
  const onPageSelected = sel.all ? pageKeys.length : pageKeys.filter((k) => sel.keys.has(k)).length;
  const pageAllSelected = pageKeys.length > 0 && onPageSelected === pageKeys.length;
  const listRef = useRef(students);
  listRef.current = students;

  /** The selection as an explicit set ("all matching" expanded). */
  const explicitKeys = (current) => (current.all ? new Set(listRef.current.map(rowKey)) : new Set(current.keys));

  // One stable callback for every row, so ticking re-renders only that row.
  const toggleRow = useCallback((key, index, shift) => {
    setSelection((prev) => {
      const current = prev.key === pageKey ? prev : { ...NO_SELECTION, key: pageKey };
      const keys = explicitKeys(current);
      const on = !keys.has(key);
      if (shift && current.anchor != null && current.anchor !== index) {
        const [from, to] = current.anchor < index ? [current.anchor, index] : [index, current.anchor];
        for (const s of listRef.current.slice(from, to + 1)) {
          if (on) keys.add(rowKey(s));
          else keys.delete(rowKey(s));
        }
      } else if (on) keys.add(key);
      else keys.delete(key);
      return { key: pageKey, keys, all: false, anchor: index };
    });
  }, [pageKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const togglePage = () => {
    const keys = explicitKeys(sel);
    if (pageAllSelected) pageKeys.forEach((k) => keys.delete(k));
    else pageKeys.forEach((k) => keys.add(k));
    setSelection({ key: pageKey, keys, all: false, anchor: null });
  };
  const selectAllMatching = () => setSelection({ key: pageKey, keys: new Set(), all: true, anchor: null });
  const clearSelection = useCallback(() => setSelection(NO_SELECTION), []);
  const prefetchBar = useCallback(() => { loadSelectionBar().catch(() => {}); }, []);

  useEffect(() => {
    const idle = window.requestIdleCallback ?? ((fn) => setTimeout(fn, 1500));
    const cancel = window.cancelIdleCallback ?? clearTimeout;
    const handle = idle(() => { loadSelectionBar().catch(() => {}); });
    return () => cancel(handle);
  }, []);

  const headerBoxRef = useRef(null);
  useEffect(() => {
    if (headerBoxRef.current) headerBoxRef.current.indeterminate = onPageSelected > 0 && !pageAllSelected;
  }, [onPageSelected, pageAllSelected]);

  const [blockAmount, setBlockAmount] = useState('');
  // 006Fixes / 09: for someone who already owes, "Block for what they owe" (default).
  const [blockCharge, setBlockCharge] = useState(true);
  const [blockError, setBlockError] = useState(null);
  const toast = useOptionalToast();
  const blockSchedule = (selectedStudent && sessionDocs?.[rowSession(selectedStudent)]?.schedule) ?? sessionDoc?.schedule ?? null;
  const timing = useBlockWhen(blockSchedule);
  const [showWhenProblem, setShowWhenProblem] = useState(false);
  const cancelScheduleFor = useCallback(
    (student) => onCancelSchedule?.(student?.__session ?? session, student),
    [onCancelSchedule, session]
  );

  // Phase 14: the subjects offered by the class being edited.
  const editDoc = (selectedStudent && sessionDocs?.[rowSession(selectedStudent)]) ?? sessionDoc;
  const editSubjectOptions = editForm.class ? subjectsForClass(editDoc, editForm.class) : [];

  const handleDeleteClick = (student) => {
    setSelectedStudent(student);
    setShowDeleteModal(true);
  };

  const handleEditClick = (student) => {
    setSelectedStudent(student);
    setEditForm({
      studentName: student.studentName,
      parentPhone: student.id,
      class: student.class,
      subjects: student.subjects,
      receiptMessage: student.receiptMessage
    });
    setSharedNote(null);
    setShowEditModal(true);
  };

  const handleBlockClick = (student) => {
    setSelectedStudent(student);
    setBlockReason('');
    setBlockKind(defaultBlockKind);
    setBlockAmount('');
    // 006Fixes / 09: someone who owes defaults to "Block for what they owe".
    setBlockCharge(!((Number(student?.feeBalance) || 0) > 0));
    setBlockError(null);
    timing.reset();
    setShowWhenProblem(false);
    setShowBlockModal(true);
  };

  const handleDeleteConfirm = async () => {
    if (!selectedStudent) return;

    setDeleting(true);
    await onDelete(rowSession(selectedStudent), selectedStudent.id, selectedStudent.studentName);
    setDeleting(false);
    setShowDeleteModal(false);
    setSelectedStudent(null);
  };

  const handleEditConfirm = async ({ allowShared = false } = {}) => {
    if (!selectedStudent) return;

    setSaving(true);
    const result = await onEdit(rowSession(selectedStudent), editForm.parentPhone, editForm, selectedStudent.id, { allowShared });
    setSaving(false);
    // Keep the form open on failure, so the teacher's typing is not lost.
    if (result?.success === false) {
      setSharedNote(result.mpesaUsed ?? null);
      return;
    }
    setSharedNote(null);
    setShowEditModal(false);
    setSelectedStudent(null);
  };

  /**
   * Two shapes of block, and the difference is not cosmetic.
   *
   * FEES: the amount the teacher types is posted to the ledger as a charge
   * BEFORE the block lands. Everything downstream is then automatic and
   * already built — the student's screen reads the balance off the ledger
   * (blockReason.js derives it, never stores it), the M-Pesa panel offers to
   * pay up to that balance, a part payment lowers the figure and leaves the
   * block in place, and a full payment auto-unblocks with the M-Pesa receipt
   * recorded against the entry.
   *
   * The charge is posted FIRST on purpose: blocking first would briefly show
   * the student "blocked, balance KES 0", which reads as a mistake.
   *
   * The reason string is left EMPTY for a fee block. blockReason.js shows the
   * derived balance line and any custom reason beneath it — putting "fees" in
   * the custom slot would just duplicate the line above it.
   *
   * OTHER: no ledger involvement at all, free text exactly as before.
   */
  const handleBlockConfirm = async () => {
    if (!selectedStudent) return;

    setBlockError(null);

    // 006Fixes / 09: "for what they owe" — a fee block with no new charge.
    const owesNow = (Number(selectedStudent.feeBalance) || 0) > 0;
    const noCharge = blockKind === 'fees' && feesUsable && owesNow && !blockCharge;

    // 003Fixes / 08: a scheduled block is recorded on the server now and
    // applied at that minute (the fee is charged then, not now).
    if (schedulesUsable && timing.scheduled) {
      if (timing.problem) { setShowWhenProblem(true); return; }
      const feeKind = blockKind === 'fees' && feesUsable;
      const isFees = feeKind && !noCharge;
      const amount = Number(blockAmount);
      if (isFees && (!Number.isInteger(amount) || amount < 1)) {
        setBlockError('Enter the amount owed, in whole shillings.');
        return;
      }
      setBlocking(true);
      try {
        const { runSchedule } = await import('@services/api/students');
        await runSchedule({
          items: [{ session: rowSession(selectedStudent), phone: selectedStudent.id }],
          atMs: timing.atMs,
          kind: feeKind ? 'fees' : 'other',
          amount: isFees ? amount : undefined,
          ...(feeKind ? { charge: !noCharge } : {}),
          reason: feeKind ? undefined : blockReason.trim(),
        });
        toast?.showSuccess(`${selectedStudent.studentName} will be blocked from ${formatWhen(timing.atMs)}.`, 'Scheduled');
        setShowBlockModal(false);
        setSelectedStudent(null);
      } catch (error) {
        setBlockError(error?.message ?? 'Could not schedule that. Nothing was changed.');
      } finally {
        setBlocking(false);
      }
      return;
    }

    if (noCharge) {
      // No new charge: the block message reads the balance they already owe.
      setBlocking(true);
    } else if (blockKind === 'fees' && feesUsable) {
      const amount = Number(blockAmount);
      if (!Number.isInteger(amount) || amount < 1) {
        setBlockError('Enter the amount owed, in whole shillings.');
        return;
      }

      setBlocking(true);
      try {
        await postLedgerEntry({
          session: rowSession(selectedStudent),
          phone: selectedStudent.id,
          type: 'invoice',
          amount,
          note: 'Fees due — recorded when blocking',
        });
      } catch (error) {
        logger.error('Could not post the fee charge', error);
        // Nothing is blocked if the charge failed. Blocking anyway would leave
        // the student locked out with no balance to pay and no way back in.
        setBlockError(error?.message ?? 'Could not record that amount. Nothing was changed.');
        setBlocking(false);
        return;
      }
    } else {
      setBlocking(true);
    }

    await onBlock(
      rowSession(selectedStudent),
      selectedStudent.id,
      selectedStudent.studentName,
      blockKind === 'fees' && feesUsable ? '' : blockReason
    );

    setBlocking(false);
    setShowBlockModal(false);
    setSelectedStudent(null);
    setBlockReason('');
    setBlockAmount('');
  };

  // Skeleton rather than a spinner — Phase 10 D4. The placeholder occupies the
  // real table's height, so nothing shifts when the data arrives.
  if (loading) {
    return <SkeletonTable rows={6} columns={7} />;
  }

  if (students.length === 0) {
    return (
      <div className="alert alert-info">
        <h6 className="fw-bold mb-2">
          <i className="bi bi-info-circle me-2" />
          No students registered for {session} session yet
        </h6>
        <p className="mb-3">Share the registration link with your students to get started:</p>
        <div className="input-group">
          <input
            type="text"
            className="form-control"
            value={`${window.location.origin}/${session}`}
            readOnly
          />
          <button
            className="btn copy-link-btn"
            onClick={() => {
              navigator.clipboard.writeText(`${window.location.origin}/${session}`);
            }}
          >
            <i className="bi bi-clipboard me-1" /> Copy
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      {selectedRows.length > 0 && !suspendBar && !showDeleteModal && !showEditModal && !showBlockModal && (
        <Suspense fallback={null}>
          <SelectionBarSlot
            count={selectedRows.length}
            action={bulkAction}
            onAction={onBulkAction ? () => onBulkAction(bulkAction, selectedRows, clearSelection) : null}
            onDelete={onBulkAction ? () => onBulkAction('delete', selectedRows, clearSelection) : null}
            onMarkStaff={onMarkStaff ? () => onMarkStaff(selectedRows.map(asPerson), clearSelection) : null}
            onClear={clearSelection}
            busy={bulkBusy}
          />
        </Suspense>
      )}

      {pageAllSelected && students.length > pageRows.length && (
        <div className="select-all-matching small" data-testid="select-all-matching">
          {sel.all ? (
            <>
              All {students.length} selected.{' '}
              <button type="button" className="btn btn-link btn-sm p-0 align-baseline" onClick={clearSelection}>
                Clear selection
              </button>
            </>
          ) : (
            <>
              All {pageRows.length} on this page are selected.{' '}
              <button type="button" className="btn btn-link btn-sm p-0 align-baseline fw-semibold" onClick={selectAllMatching}>
                Select all {students.length} students matching your filters
              </button>
            </>
          )}
        </div>
      )}

      {/* Fetch the selection bar's chunk the moment the teacher reaches for
          the table, if the idle prefetch has not already (first tick ≈ 0 ms). */}
      <div className="table-responsive" ref={tableRef} onPointerEnter={prefetchBar} onFocus={prefetchBar}>
        <table
          className={`table table-hover align-middle mb-0${wide ? ' student-table-fixed' : ''}`}
          style={wide ? { width: `${tableWidth}px` } : undefined}
        >
          {wide && (
            <colgroup>
              {columns.map((c) => <col key={c.id} data-col={c.id} style={{ width: `${c.currentWidth}px` }} />)}
            </colgroup>
          )}
          <thead className="table-dark">
            <tr>
              <th className="select-col-head" style={wide ? undefined : { width: '140px' }}>
                {/* A visible "Select" label (owner request), so the teacher can
                    see what the column of boxes is for. */}
                <label className="select-head mb-0" title="Tick students to block, unblock, schedule or approve them together">
                  <input
                    ref={headerBoxRef}
                    type="checkbox"
                    className="form-check-input row-select m-0"
                    aria-label="Select all students on this page"
                    checked={pageAllSelected}
                    onChange={togglePage}
                  />
                  <span className="select-head-text">Select</span>
                </label>
                <span className="select-head-num">#</span>
                {/* 011Fixes / 03: choose the columns (here, so it is on screen on phones too). */}
                <ColumnChooser layout={layout} numbersOn={numbersOn} onToggle={setHidden} onReset={reset} />
              </th>
              {columns.filter((c) => c.id !== 'select').map((c) => (
                <th key={c.id} data-col={c.id} title={wide ? c.label : undefined}>
                  {c.label}
                  {wide && c.resizable !== false && (
                    <ColumnResizer column={c} width={c.currentWidth} onResize={setWidth} onReset={resetWidth} />
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {/* Keyed by search and page: a page change or a new search/filter
                remounts the group, so rows that no longer belong leave at once
                instead of playing their exit animation beside the new ones
                (seen in Chromium, 003Fixes/02 and /08). Within the same view,
                a row removed live still animates out. */}
            <AnimatePresence key={`${pageKey ?? ''}#${page}`} initial={!paged}>
              {pageRows.map((student, i) => (
                <StudentRow
                  key={rowKey(student)}
                  student={student}
                  index={start + i}
                  selectKey={rowKey(student)}
                  selected={sel.all || sel.keys.has(rowKey(student))}
                  onSelect={toggleRow}
                  onCancelSchedule={onCancelSchedule ? cancelScheduleFor : undefined}
                  moneyShown={moneyShown}
                  session={rowSession(student)}
                  sessionName={showSessions ? (sessionNames?.[rowSession(student)] ?? rowSession(student)) : undefined}
                  animated={!paged}
                  onDelete={() => handleDeleteClick(student)}
                  onEdit={() => handleEditClick(student)}
                  onView={onView ? () => onView(student) : undefined}
                  onBlock={() => handleBlockClick(student)}
                  onUnblock={onUnblock}
                  onApprove={onApprove}
                  onDecline={onDecline}
                  terms={terms}
                  columns={columnIds}
                />
              ))}
            </AnimatePresence>
          </tbody>
        </table>
      </div>

      {pageCount > 1 && <TablePager page={page} pageCount={pageCount} onPage={goToPage} />}

      <div className="d-flex justify-content-between align-items-center mt-3 p-3 bg-light rounded">
        <span className="text-muted" data-testid="table-total">
          <i className="bi bi-people me-1" />
          {pageCount > 1 ? (
            <>
              Showing <strong>{start + 1}–{start + pageRows.length}</strong> of {students.length}
              {totalCount != null && totalCount !== students.length ? ` (${totalCount} in total)` : ''} students
            </>
          ) : totalCount != null && totalCount !== students.length ? (
            <>Showing <strong>{students.length}</strong> of {totalCount} students</>
          ) : (
            <>Total: <strong>{students.length}</strong> student{students.length !== 1 ? 's' : ''}</>
          )}
        </span>
        <button
          className="btn btn-outline-primary btn-sm"
          // 011Fixes / 04: the PDF prints the columns shown here.
          onClick={() => onExport(session, { columns })}
        >
          <i className="bi bi-file-earmark-pdf me-1" />
          Export to PDF
        </button>
      </div>

      {/* Delete Confirmation Modal */}
      {showDeleteModal && selectedStudent && (
        <Modal
          title="Delete Student"
          onClose={() => setShowDeleteModal(false)}
          onConfirm={handleDeleteConfirm}
          loading={deleting}
          type="danger"
        >
          <div className="text-center">
            <div className="modal-icon danger mb-3">
              <i className="bi bi-exclamation-triangle" />
            </div>
            <p className="mb-3">
              Are you sure you want to delete <strong>{selectedStudent.studentName}</strong>?
            </p>
            <p className="text-muted mb-3">
              <small>Parent Phone: {selectedStudent.id}</small>
            </p>
            <div className="alert alert-warning text-start">
              This cannot be undone. Their <strong>private notes are deleted too</strong>, and they will
              need to register again to rejoin. Their fee history is kept for your records.
            </div>
          </div>
        </Modal>
      )}

      {/* Edit Student Modal */}
      {showEditModal && selectedStudent && (
        <Modal
          title="Edit Student"
          onClose={() => { setShowEditModal(false); setSharedNote(null); }}
          onConfirm={() => handleEditConfirm()}
          loading={saving}
          type="primary"
        >
          <div className="mb-3">
            <label className="form-label fw-bold">
              <i className="bi bi-person me-2" />
              Student Name
            </label>
            <input
              type="text"
              className="form-control"
              value={editForm.studentName || ''}
              onChange={(e) => setEditForm({ ...editForm, studentName: e.target.value })}
            />
          </div>

          <div className="mb-3">
            <label className="form-label fw-bold">
              <i className="bi bi-telephone me-2" />
              Parent Phone
            </label>
            <input
              type="tel"
              inputMode="tel"
              className="form-control"
              value={editForm.parentPhone || ''}
              onChange={(e) => setEditForm({ ...editForm, parentPhone: e.target.value })}
              placeholder="+254712345678"
            />
            <small className="text-muted">
              International format without the leading 0, e.g. +254712345678. Changing it moves the
              student&apos;s notes and fee history to the new number.
            </small>
          </div>

          <div className="mb-3">
            <label className="form-label fw-bold">
              <i className="bi bi-book me-2" />
              Class
            </label>
            <input
              type="text"
              className="form-control"
              value={editForm.class || ''}
              onChange={(e) => setEditForm({ ...editForm, class: e.target.value })}
            />
          </div>

          <div className="mb-3">
            <label className="form-label fw-bold" id="edit-subjects-label">
              <i className="bi bi-journal-text me-2" />
              Subjects
            </label>
            {/* Phase 14: the student's class's subjects as checkboxes. Any
                subject they already have that is not on the list stays ticked
                (shown as "not on this class's list"); a class without a list
                keeps the text box. */}
            {editSubjectOptions.length > 0 ? (
              <SubjectPicker
                options={editSubjectOptions}
                value={parseSubjects(editForm.subjects || '')}
                onChange={(names) => setEditForm({ ...editForm, subjects: joinSubjects(names) })}
                lockCompulsory={false}
                describedBy="edit-subjects-label"
                legend={`Subjects for ${editForm.class}`}
              />
            ) : (
              <input
                type="text"
                className="form-control"
                value={editForm.subjects || ''}
                onChange={(e) => setEditForm({ ...editForm, subjects: e.target.value })}
                placeholder="Math, English, Science"
                aria-labelledby="edit-subjects-label"
              />
            )}
          </div>

          <div className="mb-3">
            <label className="form-label fw-bold">
              <i className="bi bi-receipt me-2" />
              Payment Receipt
            </label>
            <textarea
              className="form-control"
              rows="3"
              value={editForm.receiptMessage || ''}
              onChange={(e) => { setEditForm({ ...editForm, receiptMessage: e.target.value }); setSharedNote(null); }}
              placeholder="Payment details or receipt message"
            />
            {sharedNote && (
              <div className="alert alert-warning small mt-2 mb-0" role="alert">
                <div>{sharedNote}</div>
                <div className="mt-1">To use it for both (siblings, one payment for two), choose Use it anyway.</div>
                <button
                  type="button"
                  className="btn btn-sm btn-warning mt-2"
                  disabled={saving}
                  onClick={() => handleEditConfirm({ allowShared: true })}
                >
                  Use it anyway
                </button>
              </div>
            )}
          </div>

          {/* 007Fixes / 09 (owner): a teacher registered like a student. Turning
              it on asks to confirm (the balance it closes, the other session). */}
          {onMarkStaff && (
            <div className="form-check form-switch mb-3">
              <input
                id="edit-is-staff"
                type="checkbox"
                role="switch"
                className="form-check-input"
                checked={false}
                onChange={() => {
                  const person = asPerson(selectedStudent);
                  setShowEditModal(false);
                  onMarkStaff([person]);
                }}
              />
              <label className="form-check-label fw-semibold" htmlFor="edit-is-staff">
                This is a teacher (staff)
              </label>
              <div className="small text-muted">Staff aren&apos;t counted as students and are never blocked.</div>
            </div>
          )}

          <div className="alert alert-info">
            <i className="bi bi-info-circle me-2" />
            <small>If you change the phone number, a new record will be created and the old one will be removed.</small>
          </div>
        </Modal>
      )}

      {/* Block Student Modal */}
      {showBlockModal && selectedStudent && (
        <Modal
          title="Block Student"
          onClose={() => setShowBlockModal(false)}
          onConfirm={handleBlockConfirm}
          loading={blocking}
          type="danger"
          confirmLabel={timing.scheduled ? 'Schedule block' : 'Confirm'}
        >
          <div className="text-center">
            <div className="modal-icon danger mb-3">
              <i className="bi bi-slash-circle" />
            </div>
            <p className="mb-3">
              Block <strong>{selectedStudent.studentName}</strong> from accessing{' '}
              {sessionNames?.[rowSession(selectedStudent)] ?? `${rowSession(selectedStudent)} session`}?
            </p>
            <p className="text-muted mb-3">
              <small>Parent Phone: {selectedStudent.id}</small>
            </p>

            <BlockForm
              kind={blockKind}
              onKind={setBlockKind}
              amount={blockAmount}
              onAmount={setBlockAmount}
              reason={blockReason}
              onReason={setBlockReason}
              error={blockError}
              feesUsable={feesUsable}
              feesFlag={feesFlag}
              timing={schedulesUsable ? { ...timing, showProblem: showWhenProblem } : null}
              scheduleLocked={!schedulesUsable}
              owing={(Number(selectedStudent.feeBalance) || 0) > 0
                ? { count: 1, total: Number(selectedStudent.feeBalance), nothing: 0 }
                : null}
              charge={blockCharge}
              onCharge={setBlockCharge}
            />
          </div>
        </Modal>
      )}
    </>
  );
}
