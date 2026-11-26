"use client";

import { useState, useMemo, useCallback } from "react";
import { BookOpen, ChevronDown, FileText, Hash, Loader2 } from "lucide-react";
import { SURAHS, SURAH_BY_NUMBER, toArabicNumeral } from "@/lib/data/surahs";
import { useMutation } from "@/hooks/useMutation";
import { cn } from "@/lib/utils";

interface Props {
  studentId: string;
  onSuccess?: () => void;
}

export function ProgressForm({ studentId, onSuccess }: Props) {
  const [surahNumber, setSurahNumber] = useState<number | "">("");
  const [juzNumber, setJuzNumber] = useState<number | "">("");
  const [fromAyah, setFromAyah] = useState<string>("");
  const [toAyah, setToAyah] = useState<string>("");
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [note, setNote] = useState("");
  const { mutate, isSubmitting: submitting, error: serverError } = useMutation("progress", "create");
  const [surahSearch, setSurahSearch] = useState("");
  const [showDropdown, setShowDropdown] = useState(false);
  const [progressType, setProgressType] = useState<"memorization" | "revision">("memorization");

  // Auto-set juz when surah is selected
  const handleSurahSelect = useCallback((num: number) => {
    setSurahNumber(num);
    const surah = SURAH_BY_NUMBER.get(num);
    if (surah) {
      setJuzNumber(surah.juz);
    }
    setShowDropdown(false);
    setSurahSearch("");
    setErrorMsg("");
  }, []);

  const filteredSurahs = useMemo(() => {
    const q = surahSearch.trim();
    if (!q) return SURAHS;
    return SURAHS.filter(
      (s) =>
        s.name_ar.includes(q) ||
        String(s.number).includes(q)
    );
  }, [surahSearch]);

  const selectedSurah = typeof surahNumber === "number" ? SURAH_BY_NUMBER.get(surahNumber) : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!surahNumber || !juzNumber) return;

    setErrorMsg("");

    const fromNum = fromAyah ? parseInt(fromAyah) : null;
    const toNum = toAyah ? parseInt(toAyah) : null;

    if (fromNum !== null && (isNaN(fromNum) || fromNum < 1)) {
      setErrorMsg("رقم الآية يجب أن يكون أكبر من الصفر.");
      return;
    }
    if (toNum !== null && (isNaN(toNum) || toNum < 1)) {
      setErrorMsg("رقم الآية يجب أن يكون أكبر من الصفر.");
      return;
    }

    if (fromNum !== null && toNum !== null && fromNum > toNum) {
      setErrorMsg("بداية الآية لا يمكن أن تكون أكبر من نهاية الآية.");
      return;
    }

    if (selectedSurah) {
      if (fromNum !== null && fromNum > selectedSurah.verses) {
        setErrorMsg(`بداية الآية تتجاوز عدد آيات السورة (${selectedSurah.verses}).`);
        return;
      }
      if (toNum !== null && toNum > selectedSurah.verses) {
        setErrorMsg(`نهاية الآية تتجاوز عدد آيات السورة (${selectedSurah.verses}).`);
        return;
      }
    }

    try {
      const result = await mutate({
          student_id: studentId,
          surah_number: surahNumber,
          juz_number: juzNumber,
          from_ayah: fromNum,
          to_ayah: toNum,
          type: progressType,
          note,
      });
      if (result) {
        setSurahNumber("");
        setJuzNumber("");
        setFromAyah("");
        setToAyah("");
        setProgressType("memorization");
        setNote("");
        onSuccess?.();
      } else {
        setErrorMsg("");
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "حدث خطأ أثناء حفظ التقدم.");
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="rounded-[var(--radius-xl)] border border-border-card bg-white p-5 shadow-card motion-fade-up"
    >
      <div className="mb-4 flex items-center gap-2">
        <div className="flex h-9 w-9 items-center justify-center rounded-[var(--radius-md)] bg-emerald-50">
          <BookOpen className="h-4.5 w-4.5 text-emerald-600" />
        </div>
        <h3 className="text-[var(--text-h3)] font-bold leading-[var(--text-h3--line-height)] text-text-title">
          تسجيل تقدم جديد
        </h3>
      </div>

      {(errorMsg || serverError) && (
        <div className="mb-4 rounded-[var(--radius-md)] border border-red-200 bg-red-50 p-3 text-[var(--text-small)] font-medium text-red-800">
          {errorMsg || serverError}
        </div>
      )}

      {/* Progress Type Segmented Toggle */}
      <div className="mb-4">
        <span
          id="progress-type-label"
          className="mb-1.5 block text-[var(--text-small)] font-medium text-text-label"
        >
          نوع التقدم <span className="text-red-500">*</span>
        </span>
        <div
          role="group"
          aria-labelledby="progress-type-label"
          className="inline-flex rounded-[var(--radius-md)] bg-surface-subtle p-1 border border-border-subtle gap-1"
        >
          <button
            type="button"
            onClick={() => setProgressType("memorization")}
            className={cn(
              "h-9 px-5 text-sm font-semibold rounded-[var(--radius-sm)] transition-all cursor-pointer",
              progressType === "memorization"
                ? "bg-white text-primary shadow-sm"
                : "text-text-muted hover:text-text-body hover:bg-surface-subtle/80"
            )}
          >
            حفظ
          </button>
          <button
            type="button"
            onClick={() => setProgressType("revision")}
            className={cn(
              "h-9 px-5 text-sm font-semibold rounded-[var(--radius-sm)] transition-all cursor-pointer",
              progressType === "revision"
                ? "bg-white text-primary shadow-sm"
                : "text-text-muted hover:text-text-body hover:bg-surface-subtle/80"
            )}
          >
            مراجعة
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {/* Surah Dropdown */}
        <div className="relative">
          <span
            id="progress-surah-label"
            className="mb-1.5 block text-[var(--text-small)] font-medium text-text-label"
          >
            السورة <span className="text-red-500">*</span>
          </span>
          <button
            type="button"
            id="progress-surah-button"
            aria-labelledby="progress-surah-label progress-surah-button"
            onClick={() => setShowDropdown(!showDropdown)}
            className={cn(
              "flex h-11 w-full items-center justify-between rounded-[var(--radius-md)] border px-3 text-[var(--text-body)] transition-colors",
              showDropdown
                ? "border-primary bg-white ring-2 ring-primary/20"
                : "border-border-subtle bg-surface-subtle hover:border-primary/30"
            )}
          >
            <span className={selectedSurah ? "text-text-title font-medium" : "text-text-placeholder"}>
              {selectedSurah
                ? `${toArabicNumeral(selectedSurah.number)}. ${selectedSurah.name_ar}`
                : "اختر السورة"}
            </span>
            <ChevronDown className={cn("h-4 w-4 text-text-muted transition-transform", showDropdown && "rotate-180")} />
          </button>

          {showDropdown && (
            <div className="absolute right-0 top-full z-30 mt-1 max-h-60 w-full overflow-hidden rounded-[var(--radius-md)] border border-border-subtle bg-white shadow-lg motion-pop">
              <div className="sticky top-0 border-b border-border-subtle bg-white p-2">
                <input
                  type="text"
                  value={surahSearch}
                  onChange={(e) => setSurahSearch(e.target.value)}
                  placeholder="ابحث عن سورة..."
                  className="h-9 w-full rounded-[var(--radius-sm)] border border-border-subtle bg-surface-subtle px-3 text-[var(--text-small)] placeholder:text-text-placeholder focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                  autoFocus
                />
              </div>
              <ul className="max-h-48 overflow-y-auto py-1">
                {filteredSurahs.map((s) => (
                  <li key={s.number}>
                    <button
                      type="button"
                      onClick={() => handleSurahSelect(s.number)}
                      className={cn(
                        "flex w-full items-center gap-2 px-3 py-2 text-start text-[var(--text-small)] transition-colors hover:bg-surface-subtle",
                        surahNumber === s.number && "bg-primary/5 font-bold text-primary"
                      )}
                    >
                      <span className="inline-flex h-6 w-8 items-center justify-center rounded-[var(--radius-xs)] bg-surface-subtle text-[10px] font-bold text-text-muted">
                        {toArabicNumeral(s.number)}
                      </span>
                      <span>{s.name_ar}</span>
                      <span className="ms-auto text-[10px] text-text-muted">
                        جزء {toArabicNumeral(s.juz)}
                      </span>
                    </button>
                  </li>
                ))}
                {filteredSurahs.length === 0 && (
                  <li className="px-3 py-4 text-center text-[var(--text-small)] text-text-muted">
                    لا توجد نتائج
                  </li>
                )}
              </ul>
            </div>
          )}
        </div>

        {/* Juz Number */}
        <div>
          <label
            htmlFor="progress-juz"
            className="mb-1.5 block text-[var(--text-small)] font-medium text-text-label"
          >
            الجزء <span className="text-red-500">*</span>
          </label>
          <div className="relative">
            <Hash className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" />
            <select
              id="progress-juz"
              value={juzNumber}
              onChange={(e) => {
                setJuzNumber(e.target.value ? parseInt(e.target.value) : "");
                setErrorMsg("");
              }}
              className="h-11 w-full appearance-none rounded-[var(--radius-md)] border border-border-subtle bg-surface-subtle pe-3 ps-9 text-[var(--text-body)] text-text-title transition-colors focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            >
              <option value="">اختر الجزء</option>
              {Array.from({ length: 30 }, (_, i) => i + 1).map((j) => (
                <option key={j} value={j}>
                  الجزء {toArabicNumeral(j)}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" />
          </div>
        </div>

        {/* From Ayah */}
        <div>
          <label
            htmlFor="progress-from-ayah"
            className="mb-1.5 block text-[var(--text-small)] font-medium text-text-label"
          >
            من آية
          </label>
          <input
            id="progress-from-ayah"
            type="number"
            min="1"
            max={selectedSurah ? selectedSurah.verses : undefined}
            value={fromAyah}
            onChange={(e) => {
              setFromAyah(e.target.value);
              setErrorMsg("");
            }}
            placeholder="اختياري"
            className="h-11 w-full rounded-[var(--radius-md)] border border-border-subtle bg-surface-subtle px-3 text-[var(--text-body)] text-text-title placeholder:text-text-placeholder transition-colors focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
          />
        </div>

        {/* To Ayah */}
        <div>
          <label
            htmlFor="progress-to-ayah"
            className="mb-1.5 block text-[var(--text-small)] font-medium text-text-label"
          >
            إلى آية
          </label>
          <input
            id="progress-to-ayah"
            type="number"
            min="1"
            max={selectedSurah ? selectedSurah.verses : undefined}
            value={toAyah}
            onChange={(e) => {
              setToAyah(e.target.value);
              setErrorMsg("");
            }}
            placeholder="اختياري"
            className="h-11 w-full rounded-[var(--radius-md)] border border-border-subtle bg-surface-subtle px-3 text-[var(--text-body)] text-text-title placeholder:text-text-placeholder transition-colors focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
          />
        </div>
      </div>

      {/* Note */}
      <div className="mt-4">
        <label
          htmlFor="progress-note"
          className="mb-1.5 block text-[var(--text-small)] font-medium text-text-label"
        >
          <FileText className="mb-0.5 inline h-3.5 w-3.5" /> ملاحظة
        </label>
        <textarea
          id="progress-note"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={2}
          placeholder="ملاحظة اختيارية عن أداء الطالب..."
          className="w-full resize-none rounded-[var(--radius-md)] border border-border-subtle bg-surface-subtle px-3 py-2.5 text-[var(--text-body)] text-text-title placeholder:text-text-placeholder transition-colors focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
        />
      </div>

      {/* Submit */}
      <div className="mt-4 flex justify-end">
        <button
          type="submit"
          disabled={submitting || !surahNumber || !juzNumber}
          className="inline-flex h-10 items-center gap-2 rounded-[var(--radius-md)] bg-primary px-6 text-[var(--text-body)] font-bold text-white shadow-xs transition-all hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {submitting ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              جاري الحفظ...
            </>
          ) : (
            <>
              <BookOpen className="h-4 w-4" />
              حفظ التقدم
            </>
          )}
        </button>
      </div>
    </form>
  );
}
