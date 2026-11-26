"use client";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ClipboardCheck, Loader2, Save } from "lucide-react";
import { PageLoading } from "@/components/ui/LoadingSpinner";
import { SectionCard } from "@/components/ui/SectionCard";
import { Pattern } from "@/components/ui/Pattern";
import { useQuery } from "@/hooks/useApi";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/contexts/ToastContext";
import { runMutation, restoreRejectedMutation } from "@/hooks/mutations";
import { getDb } from "@/lib/db/schema";
import { decryptRow } from "@/lib/db/repos/index";
import type {
  DailyRecordRecord,
  WeeklyPlanRecord,
} from "@/lib/db/repos/records";
import { confirmOperation, OperationRejectedError } from "@/lib/sync/push";
import { pullSync } from "@/lib/sync/pull";
import { todayISOInTimeZone } from "@/lib/dates/local";
import type {
  DailyRecordRecord as DailyRec,
  StudentWithTeacher,
  TeacherWithUser,
} from "@/hooks/queries";
import { AttendanceRow, type DraftRecord } from "./AttendanceRow";

function todayISO(): string {
  return todayISOInTimeZone();
}

/** Saturday on or before `d`, as ISO date. */
function weekStartFor(d: Date): string {
  const copy = new Date(d.getTime());
  const diff = (copy.getDay() - 6 + 7) % 7;
  copy.setDate(copy.getDate() - diff);
  return copy.toISOString().slice(0, 10);
}

function weekdayKey(d: Date): "sat" | "sun" | "mon" | "tue" | "wed" | "thu" | "fri" {
  return (["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const)[d.getDay()];
}


/** Find the plan for a record date; monthly plans take precedence over legacy weekly rows. */
async function findPlanForDate(
  student_id: string,
  date: string
): Promise<string | null> {
  const rows = await getDb()
    .weekly_plans.where("student_id")
    .equals(student_id)
    .toArray();
  const plans = await Promise.all(
    rows.map(async (row) => ({
      id: row.id,
      plan: await decryptRow<WeeklyPlanRecord>(row),
    }))
  );

  const monthStart = `${date.slice(0, 7)}-01`;
  const monthlyPlan = plans.find(({ plan }) => plan.month_start === monthStart);
  if (monthlyPlan) return monthlyPlan.id;

  const weekStart = weekStartFor(new Date(`${date}T00:00:00`));
  const weeklyPlan = plans.find(
    ({ plan }) => !plan.month_start && plan.week_start === weekStart
  );
  return weeklyPlan?.id ?? null;
}

async function findDailyRecordIdByStudentAndDate(
  student_id: string,
  date: string
): Promise<string | null> {
  const db = getDb();
  try {
    const rows = await db.daily_records
      .where("[student_id+date]")
      .equals([student_id, date])
      .toArray();
    if (rows[0]?.id) return rows[0].id;
  } catch {
    // fallback if compound index is building
  }
  const allDateRows = await db.daily_records.where("date").equals(date).toArray();
  for (const r of allDateRows) {
    if (r.student_id === student_id) return r.id;
  }
  return null;
}

function AttendanceContent() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const searchParams = useSearchParams();
  const initialDate =
    searchParams.get("date") === "today"
      ? todayISO()
      : searchParams.get("date") || todayISO();

  const [date, setDate] = useState<string>(initialDate);
  const [teacherFilter, setTeacherFilter] = useState<string>("");
  const [drafts, setDrafts] = useState<Map<string, DraftRecord>>(new Map());
  const [isSaving, setIsSaving] = useState(false);
  const dirty = Array.from(drafts.values()).some((draft) => draft.dirty);
  const saving = useRef(false);
  const draftDate = useRef(date);

  const isAdmin = user?.role === "admin";

  const studentParams = useMemo<Record<string, string | undefined>>(() => {
    return teacherFilter ? { teacher_id: teacherFilter } : {};
  }, [teacherFilter]);

  const { data: students } = useQuery<StudentWithTeacher[]>(
    "students_with_teacher",
    studentParams
  );
  const { data: records } = useQuery<DailyRec[]>("daily_records", { date });
  const { data: teachers } = useQuery<TeacherWithUser[]>(isAdmin ? "teachers" : null);

  // Seed drafts whenever students or records change.
  useEffect(() => {
    let cancelled = false;
    const buildDrafts = async () => {
      const map = new Map<string, DraftRecord>();

      // Build a plan_id → student_id map as fallback for older local records.
      const planIds = new Set<string>();
      (records ?? []).forEach((r) => { if (r.weekly_plan_id) planIds.add(r.weekly_plan_id); });
      const planToStudent = new Map<string, string>();
      for (const pid of planIds) {
        const row = await getDb().weekly_plans.get(pid);
        if (row) planToStudent.set(pid, row.student_id);
      }

      const recordsByStudent = new Map<string, DailyRec>();
      (records ?? []).forEach((r) => {
        const sid = r.student_id || (r.weekly_plan_id ? planToStudent.get(r.weekly_plan_id) : null);
        if (sid) recordsByStudent.set(sid, r);
      });

      (students ?? []).forEach((s) => {
        const existing = recordsByStudent.get(s.id);
        map.set(s.id, {
          student_id: s.id,
          student_name: s.full_name,
          record_id: existing?.id,
          attendance: existing?.attendance,
          surah_name: existing?.surah_name ?? "",
          from_ayah: existing?.from_ayah ?? "",
          to_ayah: existing?.to_ayah ?? "",
          from_page: existing?.from_page ?? "",
          memorized_lines: existing?.memorized_lines ?? 0,
          quality: existing?.quality ?? "none",
          morals_rating: existing?.morals_rating ?? "none",
          note: existing?.note ?? "",
          review_surah_name: existing?.review_surah_name ?? "",
          review_from_ayah: existing?.review_from_ayah ?? "",
          review_to_ayah: existing?.review_to_ayah ?? "",
          review_lines: existing?.review_lines ?? 0,
          review_quality: existing?.review_quality ?? "none",
          next_memorization_target: existing?.next_memorization_target ?? "",
          next_memorization_from_ayah: existing?.next_memorization_from_ayah ?? "",
          next_memorization_to_ayah: existing?.next_memorization_to_ayah ?? "",
          next_review_target: existing?.next_review_target ?? "",
          next_review_from_ayah: existing?.next_review_from_ayah ?? "",
          next_review_to_ayah: existing?.next_review_to_ayah ?? "",
          dirty: false,
        });
      });

      if (!cancelled) {
        const sameDate = draftDate.current === date;
        draftDate.current = date;
        setDrafts((previous) => {
          if (sameDate) for (const [id, draft] of previous) {
            if (draft.dirty && map.has(id)) map.set(id, draft);
          }
          return map;
        });
      }
    };
    void buildDrafts();
    return () => {
      cancelled = true;
    };
  }, [students, records, date]);

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  const updateDraft = (studentId: string, patch: Partial<DraftRecord>) => {
    setDrafts((prev) => {
      const next = new Map(prev);
      const cur = next.get(studentId);
      if (cur) next.set(studentId, { ...cur, ...patch, dirty: true });
      return next;
    });

  };

  const saveAll = async () => {
    if (saving.current) return;
    if (!dirty) {
      showToast("لا توجد تغييرات", "info");
      return;
    }

    const selectedDay = new Date(date + "T00:00:00").getDay();
    if (selectedDay === 5) {
      showToast("لا يمكن تسجيل الحضور ليوم الجمعة", "error");
      return;
    }

    saving.current = true;
    setIsSaving(true);
    try {

    const day = weekdayKey(new Date(`${date}T00:00:00`));

    const dirtyDrafts = Array.from(drafts.values()).filter((d) => d.dirty);
    let queued = false;
    const errors: string[] = [];

    for (const d of dirtyDrafts) {
      if (!d.attendance) { errors.push("اختر حالة الحضور للطالب " + d.student_name); continue; }

      const planId = await findPlanForDate(d.student_id, date);
      const existingId = d.record_id ?? (await findDailyRecordIdByStudentAndDate(d.student_id, date));
      const payload = {
        student_id: d.student_id,
        weekly_plan_id: planId ?? null,
        day,
        date,
        attendance: d.attendance,
        surah_name: d.surah_name,
        from_ayah: d.from_ayah === "" ? null : Number(d.from_ayah),
        to_ayah: d.to_ayah === "" ? null : Number(d.to_ayah),
        from_page: d.from_page === "" ? null : Number(d.from_page),
        memorized_lines: d.memorized_lines,
        quality: d.quality,
        morals_rating: d.morals_rating,
        note: d.note,
        review_surah_name: d.review_surah_name,
        review_from_ayah: d.review_from_ayah === "" ? null : Number(d.review_from_ayah),
        review_to_ayah: d.review_to_ayah === "" ? null : Number(d.review_to_ayah),
        review_lines: d.review_lines,
        review_quality: d.review_quality,
        next_memorization_target: d.next_memorization_target,
        next_memorization_from_ayah: d.next_memorization_from_ayah === "" ? null : Number(d.next_memorization_from_ayah),
        next_memorization_to_ayah: d.next_memorization_to_ayah === "" ? null : Number(d.next_memorization_to_ayah),
        next_review_target: d.next_review_target,
        next_review_from_ayah: d.next_review_from_ayah === "" ? null : Number(d.next_review_from_ayah),
        next_review_to_ayah: d.next_review_to_ayah === "" ? null : Number(d.next_review_to_ayah),
      };
      const res = existingId
        ? await runMutation({
            resource: "daily_record",
            action: "update",
            payload: { id: existingId, ...payload },
          })
        : await runMutation({
            resource: "daily_record",
            action: "create",
            payload,
          });
      if (!res.ok || !res.opId) {
        errors.push(res.error ?? "تعذّر حفظ السجل.");
        continue;
      }
      try {
        const confirmation = await confirmOperation(res.opId);
        queued ||= confirmation.queued;
        setDrafts((previous) => {
          const next = new Map(previous);
          if (next.get(d.student_id) === d) next.set(d.student_id, { ...d, record_id: res.id, dirty: false });
          return next;
        });
      } catch (err) {
        if (err instanceof OperationRejectedError && err.permanent) await restoreRejectedMutation(res);
        errors.push(err instanceof Error ? err.message : "تعذّر حفظ السجل.");
      }
    }

    if (!queued) await pullSync();
    if (errors.length > 0) {
      showToast(errors.join("، "), "error");
    } else {
      showToast(queued ? "حُفظ الحضور على الجهاز وينتظر المزامنة مع الخادم." : "تم حفظ الحضور والتقييم بنجاح", queued ? "info" : "success");
    }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "تعذّر حفظ الحضور.", "error");
    } finally {
      saving.current = false;
      setIsSaving(false);
    }
  };

  const studentList = students ?? [];

  const attendanceStats = useMemo(() => {
    const all = Array.from(drafts.values());
    const total = all.length;
    const present = all.filter((d) => d.attendance === "present").length;
    const absent = all.filter((d) => d.attendance === "absent").length;
    const recorded = all.filter((d) => d.attendance).length;
    return { total, present, absent, recorded };
  }, [drafts]);

  // Side-effect: silence unused imports warnings in stripped build
  void decryptRow;
  const _dummy: DailyRecordRecord | null = null;
  void _dummy;

  return (
    <div className="space-y-6 max-w-5xl mx-auto pb-10">
      <div
        className="relative overflow-hidden rounded-[24px] p-6 text-white shadow-lg shadow-primary/20"
        style={{ background: "linear-gradient(135deg, #0b5394, #083d73)" }}
      >
        <Pattern kind="star8" color="#eabd5b" opacity={0.25} size={48} />
        <div className="relative flex items-center gap-3">
          <div className="w-12 h-12 bg-white/15 backdrop-blur rounded-[14px] flex items-center justify-center">
            <ClipboardCheck className="w-6 h-6 text-secondary" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-white">تسجيل الحضور</h1>
            <p className="text-xs text-white/80">حفظ حضور وغياب الطلاب</p>
          </div>
        </div>
      </div>

      <SectionCard padding="lg" radius="xl">

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mt-4">
          <div className="space-y-1.5">
            <label
              htmlFor="attendance-date"
              className="block text-xs font-bold text-text-body"
            >
              التاريخ
            </label>
            <input
              id="attendance-date"
              type="date"
              value={date}
              max={todayISO()}
              onChange={(e) => setDate(e.target.value)}
              className="h-11 w-full rounded-[14px] border border-border-subtle bg-white px-4 text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
              dir="ltr"
            />
          </div>
          {isAdmin && (
            <div className="space-y-1.5">
              <label htmlFor="attendance-teacher-filter" className="block text-xs font-bold text-text-body">المحفظ</label>
              <select
                id="attendance-teacher-filter"
                value={teacherFilter}
                onChange={(e) => setTeacherFilter(e.target.value)}
                className="h-11 w-full rounded-[14px] border border-border-subtle bg-white px-4 text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
              >
                <option value="">جميع المحفظين</option>
                {(teachers ?? []).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.full_name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="flex items-end">
            <button
              type="button"
              onClick={saveAll}
              disabled={isSaving || !dirty}
              className="w-full h-11 px-4 bg-primary text-white text-sm font-bold rounded-[14px] hover:bg-primary/90 disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              حفظ الكل
            </button>
          </div>
        </div>
      </SectionCard>

      {attendanceStats.total > 0 && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <SectionCard padding="sm" radius="md" className="text-center">
            <p className="text-[10px] text-text-muted font-medium mb-1">الحاضرون</p>
            <h3 className="text-2xl font-black text-attend-present-text">{attendanceStats.present}</h3>
          </SectionCard>
          <SectionCard padding="sm" radius="md" className="text-center">
            <p className="text-[10px] text-text-muted font-medium mb-1">الغائبون</p>
            <h3 className="text-2xl font-black text-attend-absent-text">{attendanceStats.absent}</h3>
          </SectionCard>
          <SectionCard padding="sm" radius="md" className="text-center">
            <p className="text-[10px] text-text-muted font-medium mb-1">تم التسجيل</p>
            <h3 className="text-2xl font-black text-primary">
              {attendanceStats.recorded}
              <span className="text-sm text-text-muted font-bold">/{attendanceStats.total}</span>
            </h3>
          </SectionCard>
        </div>
      )}

      <div className="space-y-3">
        {studentList.length === 0 ? (
          <SectionCard padding="lg" radius="xl" className="py-12 text-center">
            <p className="text-sm text-text-muted font-medium">لا يوجد طلاب</p>
          </SectionCard>
        ) : (
          studentList.map((student) => {
            const draft = drafts.get(student.id);
            if (!draft) return null;
            return (
              <AttendanceRow
                key={student.id}
                draft={draft}
                onChange={(patch) => updateDraft(student.id, patch)}
              />
            );
          })
        )}
      </div>
    </div>
  );
}

export default function AttendancePage() {
  return (
    <Suspense fallback={<PageLoading />}>
      <AttendanceContent />
    </Suspense>
  );
}
