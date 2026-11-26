"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Printer, Loader2 } from "lucide-react";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { useMutation } from "@/hooks/useMutation";
import { useQuery } from "@/hooks/useApi";
import type { CourseRecord, TeacherWithUser } from "@/hooks/queries";
import type { CreateStudentRequest } from "@/types/api";
import { RoleGate } from "@/components/auth/RoleGate";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/contexts/ToastContext";
import { api } from "@/lib/api";
import { requiredString } from "@/lib/validators";

function SectionTitle({ number, title }: { number: number; title: string }) {
  return (
    <div className="flex items-center gap-3 mb-5 mt-8">
      <div className="w-8 h-8 rounded-full bg-secondary text-white flex items-center justify-center text-base font-bold shrink-0">
        {number}
      </div>
      <h3 className="font-bold text-secondary text-lg shrink-0">{title}</h3>
      <div className="flex-1 h-px bg-[#e6e6e6]" />
    </div>
  );
}

function SectionBand({ title }: { title: string }) {
  return (
    <div className="bg-secondary text-white font-bold text-center py-2.5 rounded-[10px] mb-5 mt-8 max-w-[200px] mx-auto text-sm">
      {title}
    </div>
  );
}

function FormGroup({ label, name, type = "text", value, onChange, error, placeholder }: {
  label: string; name: string; type?: string; value: string; onChange: (name: string, value: string) => void; error?: string; placeholder?: string;
}) {
  return (
    <div className="space-y-1.5 mb-4">
      <label className="block text-base font-medium text-[#575757]">{label}</label>
      <Input
        type={type}
        value={value}
        onChange={(e) => onChange(name, e.target.value)}
        aria-label={label}
        placeholder={placeholder}
        className="border-[#e6e6e6]"
        dir={type === "tel" || type === "number" ? "ltr" : undefined}
      />
      {error && <p className="text-xs text-red-500 mt-1">{error}</p>}
    </div>
  );
}

const GRADES = [
  "الصف الأول", "الصف الثاني", "الصف الثالث", "الصف الرابع",
  "الصف الخامس", "الصف السادس", "الصف السابع", "الصف الثامن",
  "الصف التاسع", "الصف العاشر", "الصف الحادي عشر", "الصف الثاني عشر",
];

function GradeSelect({ value, onChange, error }: { value: string; onChange: (name: string, value: string) => void; error?: string }) {
  return (
    <div className="space-y-1.5 mb-4">
      <label htmlFor="register-grade" className="block text-base font-medium text-[#575757]">الصف الدراسي:</label>
      <select
        id="register-grade"
        value={value}
        onChange={(e) => onChange("grade", e.target.value)}
        className="w-full border border-[#e6e6e6] rounded-md px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-primary/20"
      >
        <option value="">اختر الصف...</option>
        {GRADES.map((g, i) => (
          <option key={i + 1} value={String(i + 1)}>{g}</option>
        ))}
      </select>
      {error && <p className="text-xs text-red-500 mt-1">{error}</p>}
    </div>
  );
}

function TeacherSelect({ value, onChange, teachers }: {
  value: string;
  onChange: (name: string, value: string) => void;
  teachers: { id: string; full_name: string }[];
}) {
  return (
    <div className="space-y-1.5 mb-4">
      <label htmlFor="register-teacher" className="block text-base font-medium text-[#575757]">اسم الشيخ:</label>
      <select
        id="register-teacher"
        value={value}
        onChange={(e) => onChange("teacher_id", e.target.value)}
        className="w-full border border-[#e6e6e6] rounded-md px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-primary/20"
      >
        <option value="">اختر الشيخ...</option>
        {teachers.map((t) => (
          <option key={t.id} value={t.id}>{t.full_name}</option>
        ))}
      </select>
    </div>
  );
}

function AgeDisplay({ birthdate }: { birthdate: string }) {
  if (!birthdate) return null;
  const birth = new Date(birthdate);
  const today = new Date();
  let age = today.getFullYear() - birth.getFullYear();
  const m = today.getMonth() - birth.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < birth.getDate())) age--;
  if (isNaN(age) || age < 0 || age > 120) return null;
  return (
    <div className="mb-4 -mt-2 text-sm text-[#575757]">
      العمر: <span className="font-semibold text-secondary">{age} سنة</span>
    </div>
  );
}

function CheckboxItem({ label, checked, onChange }: { label: string; checked: boolean; onChange: () => void }) {
  return (
    <label className="flex items-center justify-end flex-row-reverse gap-3 cursor-pointer">
      <span className="text-sm font-medium text-text-body">{label}</span>
      <input
        type="checkbox"
        checked={checked}
        onChange={onChange}
        className="w-5 h-5 rounded border-border-subtle text-primary focus:ring-primary/20 accent-secondary bg-surface-subtle"
      />
    </label>
  );
}

function StudentRegistrationInner() {
  const router = useRouter();
  const { user } = useAuth();
  const { showToast } = useToast();
  const isTeacherActor = user?.role === "teacher";
  const { mutate, isSubmitting: isMutating, fieldErrors } = useMutation("student", "create");
  const [isRequestSubmitting, setIsRequestSubmitting] = useState(false);
  const [showOptionalDetails, setShowOptionalDetails] = useState(false);
  const isSubmitting = isMutating || isRequestSubmitting;

  const [form, setForm] = useState({
    national_id: "",
    full_name: "",
    birthdate: "",
    grade: "",
    phone_number: "",
    whatsapp: "",
    address: "",
    teacher_id: "",
    guardian_name: "",
    guardian_national_id: "",
    guardian_mobile: "",
    bank_account_number: "",
    bank_account_name: "",
  });

  const [health, setHealth] = useState({
    martyr_son: false,
    sick: false,
    injured: false,
    other: false,
  });

  const [skills, setSkills] = useState({
    quran: false,
    nasheed: false,
    poetry: false,
    other: false,
  });

  const [healthOtherText, setHealthOtherText] = useState("");
  const [skillsOtherText, setSkillsOtherText] = useState("");
  const [selectedCourses, setSelectedCourses] = useState<string[]>([]);
  const [bankAccountType, setBankAccountType] = useState("");

  const { data: teachers } = useQuery<TeacherWithUser[]>("teachers");
  const { data: courses } = useQuery<CourseRecord[]>("courses");

  const handleChange = (name: string, value: string) => {
    setForm((prev) => ({ ...prev, [name]: value }));
  };

  const getFieldError = (name: string): string | undefined => {
    if (!fieldErrors) return undefined;
    const err = fieldErrors[name];
    if (Array.isArray(err)) return err[0];
    if (typeof err === "string") return err;
    return undefined;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const nameCheck = requiredString(form.full_name, "اسم الطالب");
    if (!nameCheck.ok) {
      showToast(nameCheck.error, "error");
      return;
    }

    let health_status = "normal";
    if (health.martyr_son) health_status = "martyr_son";
    else if (health.sick) health_status = "sick";
    else if (health.injured) health_status = "injured";
    else if (health.other) health_status = "other";

    const body: CreateStudentRequest = {
      ...form,
      teacher_id: form.teacher_id || undefined,
      bank_account_type: bankAccountType || undefined,
      previous_courses: selectedCourses.join("، "),
      health_status,
      health_note: health.other ? healthOtherText : "",
      skills: { ...skills, ...(skills.other && skillsOtherText ? { other_text: skillsOtherText } : {}) } as unknown as Record<string, boolean>,
    };

    if (isTeacherActor) {
      setIsRequestSubmitting(true);
      const res = await api.post("/api/students/teacher-requests/", {
        action: "create",
        payload: body,
      });
      setIsRequestSubmitting(false);
      if (!res.success) {
        showToast(res.error.message, "error");
        return;
      }
      showToast(`تم إرسال طلب تسجيل الطالب "${form.full_name}"، بانتظار موافقة الإدارة`, "success");
      router.push("/teacher-requests");
      return;
    }

    const defaultPassword = form.phone_number ? form.phone_number.slice(-4) : "1234";
    const result = await mutate(body as unknown as Record<string, unknown>, { successMessage: `تم تسجيل الطالب "${form.full_name}" بنجاح. كلمة المرور الافتراضية: ${defaultPassword}` });
    if (result) {
      router.push("/students");
    }
  };

  return (
    <div className="max-w-md mx-auto space-y-6 pb-20">
      {/* Top Banner */}
      <div className="rounded-[16px] p-8 text-center text-white relative overflow-hidden shadow-lg" style={{ backgroundImage: "linear-gradient(270deg, #0b5394 0%, #1e88e5 100%)" }}>
        <div className="absolute top-0 right-0 w-64 h-64 bg-white/5 rounded-full blur-3xl -translate-y-1/2 translate-x-1/4"></div>
        <div className="absolute bottom-0 left-0 w-40 h-40 bg-black/10 rounded-full blur-2xl translate-y-1/3 -translate-x-1/4"></div>
        <div className="relative z-10">
          <div className="w-20 h-20 mx-auto bg-white rounded-full flex items-center justify-center mb-5 border-4 border-secondary shadow-[0px_10px_15px_0px_rgba(0,0,0,0.1)]">
            <span className="text-4xl leading-none">🕌</span>
          </div>
          <h2 className="text-xl font-bold mb-2 text-white">تسجيل طالب جديد</h2>
          <p className="text-sm text-[#dbeafe]">مركز نور الهدى لتحفيظ القرآن الكريم وعلومه</p>
        </div>
      </div>

      {/* Form Content */}
      <form className="px-2 pt-2 md:px-0 space-y-6" onSubmit={handleSubmit}>
        
        {/* Step 1: Quick Name Input */}
        <div className="bg-white p-5 rounded-[16px] border border-border-card shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-primary text-lg flex items-center gap-2">
              <span className="w-7 h-7 rounded-full bg-primary text-white flex items-center justify-center text-sm font-bold">1</span>
              بيانات الطالب الأساسية
            </h3>
            <span className="text-xs bg-emerald-100 text-emerald-800 px-2.5 py-1 rounded-full font-bold">مطلوب الاسم فقط</span>
          </div>
          
          <FormGroup 
            label="اسم الطالب الرباعي *" 
            name="full_name" 
            value={form.full_name} 
            onChange={handleChange} 
            error={getFieldError("full_name")} 
            placeholder="مثال: أحمد محمد علي حسن" 
          />

          {isTeacherActor ? (
            <p className="text-xs text-text-muted">
              سيُسجَّل الطالب في حلقتك بعد موافقة الإدارة.
            </p>
          ) : (
            <TeacherSelect value={form.teacher_id} onChange={handleChange} teachers={teachers ?? []} />
          )}

          <Button type="submit" size="lg" disabled={isSubmitting} className="w-full h-13 text-base font-bold gap-2">
            {isSubmitting ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin" />
                {isTeacherActor ? "جاري إرسال الطلب..." : "جاري تسجيل الطالب..."}
              </>
            ) : isTeacherActor ? (
              "تسجيل الطالب (إرسال للموافقة)"
            ) : (
              "تسجيل الطالب الآن"
            )}
          </Button>
        </div>

        {/* Optional Toggle Button */}
        <div className="text-center">
          <button
            type="button"
            onClick={() => setShowOptionalDetails(!showOptionalDetails)}
            className="text-sm font-bold text-secondary hover:underline inline-flex items-center gap-1 bg-surface-subtle px-4 py-2 rounded-xl border border-border-subtle transition-all"
          >
            {showOptionalDetails ? "▲ إخفاء البيانات الإضافية" : "▼ إضافة بيانات تفصيلية (اختياري)"}
          </button>
        </div>

        {/* Step 2: Optional Extra Details */}
        {showOptionalDetails && (
          <div className="bg-white p-5 rounded-[16px] border border-border-card shadow-sm space-y-6">
            <SectionTitle number={2} title="البيانات الشخصية والدراسية (اختياري)" />
            <FormGroup label="رقم الهوية:" name="national_id" type="number" value={form.national_id} onChange={handleChange} error={getFieldError("national_id")} placeholder="تترك فارغة لتوليد رقم تلقائي" />
            <FormGroup label="تاريخ الميلاد:" name="birthdate" type="date" value={form.birthdate} onChange={handleChange} error={getFieldError("birthdate")} />
            <AgeDisplay birthdate={form.birthdate} />
            <GradeSelect value={form.grade} onChange={handleChange} error={getFieldError("grade")} />
            <FormGroup label="رقم الجوال:" name="phone_number" type="tel" value={form.phone_number} onChange={handleChange} error={getFieldError("phone_number")} placeholder="05XXXXXXXX" />
            <FormGroup label="رقم الواتساب:" name="whatsapp" type="tel" value={form.whatsapp} onChange={handleChange} error={getFieldError("whatsapp")} />
            <FormGroup label="عنوان السكن:" name="address" value={form.address} onChange={handleChange} error={getFieldError("address")} />

            <div className="space-y-1.5 mb-4">
              <span id="register-prev-courses-label" className="block text-base font-medium text-[#575757]">الدورات السابقة:</span>
              <div role="group" aria-labelledby="register-prev-courses-label" className="border border-[#e6e6e6] rounded-md p-3 max-h-48 overflow-y-auto bg-white space-y-2">
                {(courses ?? []).length === 0 && (
                  <p className="text-sm text-text-muted">لا توجد دورات متاحة</p>
                )}
                {(courses ?? []).map((c) => (
                  <label key={c.id} className="flex items-center justify-end flex-row-reverse gap-3 cursor-pointer">
                    <span className="text-sm text-text-body">{c.name}</span>
                    <input
                      type="checkbox"
                      checked={selectedCourses.includes(c.name)}
                      onChange={() => {
                        setSelectedCourses((prev) =>
                          prev.includes(c.name) ? prev.filter((n) => n !== c.name) : [...prev, c.name]
                        );
                      }}
                      className="w-5 h-5 rounded border-border-subtle accent-secondary bg-surface-subtle"
                    />
                  </label>
                ))}
              </div>
            </div>

            <SectionTitle number={3} title="بيانات ولي الأمر (اختياري)" />
            <FormGroup label="الاسم رباعي:" name="guardian_name" value={form.guardian_name} onChange={handleChange} error={getFieldError("guardian_name")} />
            <FormGroup label="رقم الهوية:" name="guardian_national_id" type="number" value={form.guardian_national_id} onChange={handleChange} error={getFieldError("guardian_national_id")} />
            <FormGroup label="رقم الجوال:" name="guardian_mobile" type="tel" value={form.guardian_mobile} onChange={handleChange} error={getFieldError("guardian_mobile")} placeholder="05XXXXXXXX" />

            <SectionTitle number={4} title="البيانات المصرفية (اختياري)" />
            <FormGroup label="رقم الحساب:" name="bank_account_number" value={form.bank_account_number} onChange={handleChange} error={getFieldError("bank_account_number")} />
            <FormGroup label="اسم الحساب:" name="bank_account_name" value={form.bank_account_name} onChange={handleChange} error={getFieldError("bank_account_name")} />
            <div className="space-y-1.5 mb-4">
              <label htmlFor="register-account-type" className="block text-base font-medium text-[#575757]">نوع الحساب:</label>
              <select
        id="register-account-type"
                value={bankAccountType}
                onChange={(e) => setBankAccountType(e.target.value)}
                className="w-full border border-[#e6e6e6] rounded-md px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-primary/20"
              >
                <option value="">اختر نوع الحساب...</option>
                <option value="محفظة">محفظة</option>
                <option value="بنك فلسطين">بنك فلسطين</option>
                <option value="بنك الإسلامي الفلسطيني">بنك الإسلامي الفلسطيني</option>
              </select>
            </div>

            <SectionBand title="الحالة الصحية (اختياري)" />
            <div className="grid grid-cols-2 gap-y-5 gap-x-4 mb-4">
              <CheckboxItem label="ابن شهيد" checked={health.martyr_son} onChange={() => setHealth({ ...health, martyr_son: !health.martyr_son })} />
              <CheckboxItem label="مريض" checked={health.sick} onChange={() => setHealth({ ...health, sick: !health.sick })} />
              <CheckboxItem label="جريح" checked={health.injured} onChange={() => setHealth({ ...health, injured: !health.injured })} />
              <CheckboxItem label="أخرى" checked={health.other} onChange={() => setHealth({ ...health, other: !health.other })} />
            </div>
            {health.other && (
              <div className="mb-4">
                <Input
                  type="text"
                  value={healthOtherText}
                  onChange={(e) => setHealthOtherText(e.target.value)}
                  placeholder="اكتب التفاصيل..."
                  aria-label="تفاصيل الحالة الصحية"
                  className="border-[#e6e6e6]"
                />
              </div>
            )}

            <SectionBand title="المهارات والاهتمامات (اختياري)" />
            <div className="grid grid-cols-2 gap-y-5 gap-x-4 mb-6">
              <CheckboxItem label="قراءات قرآن" checked={skills.quran} onChange={() => setSkills({ ...skills, quran: !skills.quran })} />
              <CheckboxItem label="إنشاد" checked={skills.nasheed} onChange={() => setSkills({ ...skills, nasheed: !skills.nasheed })} />
              <CheckboxItem label="شعر" checked={skills.poetry} onChange={() => setSkills({ ...skills, poetry: !skills.poetry })} />
              <CheckboxItem label="أخرى" checked={skills.other} onChange={() => setSkills({ ...skills, other: !skills.other })} />
            </div>
            {skills.other && (
              <div className="mb-6">
                <Input
                  type="text"
                  value={skillsOtherText}
                  onChange={(e) => setSkillsOtherText(e.target.value)}
                  placeholder="اكتب التفاصيل..."
                  aria-label="تفاصيل المهارات الأخرى"
                  className="border-[#e6e6e6]"
                />
              </div>
            )}

            <Button type="submit" size="lg" disabled={isSubmitting} className="w-full h-14 text-base font-bold gap-2">
              {isSubmitting ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  {isTeacherActor ? "جاري الإرسال..." : "جاري الحفظ..."}
                </>
              ) : isTeacherActor ? (
                "إرسال طلب التسجيل"
              ) : (
                "حفظ كل البيانات وإصدار البطاقة"
              )}
            </Button>

            {!isTeacherActor && (
              <Button type="button" onClick={() => window.print()} variant="outline" className="w-full h-12 text-base font-medium border-secondary text-secondary hover:bg-[#fffcf4] gap-2">
                طباعة البطاقة
                <Printer className="w-5 h-5" />
              </Button>
            )}
          </div>
        )}
      </form>
    </div>
  );
}

export default function StudentRegistration() {
  return (
    <RoleGate roles={["admin", "teacher"]}>
      <StudentRegistrationInner />
    </RoleGate>
  );
}
