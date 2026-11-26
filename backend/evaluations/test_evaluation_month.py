from datetime import date, timedelta

from django.test import TestCase

from accounts.models import User
from evaluations.models import Evaluation
from evaluations.services.evaluation_services import evaluation_create, evaluation_update
from students.models import Student


class EvaluationMonthAndGradingDateTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_user(
            national_id="6100000001",
            phone_number="0596100001",
            password="adminpass",
            role="admin",
        )
        student_user = User.objects.create_user(
            national_id="6100000002",
            phone_number="0596100002",
            password="studentpass",
            role="student",
        )
        self.student = Student.objects.create(
            user=student_user,
            full_name="طالب اختبار الشهر",
            birthdate=date(2012, 1, 1),
            grade="السادس",
        )

    def test_scheduled_date_is_normalized_to_selected_month(self):
        evaluation = evaluation_create(
            student_id=self.student.id,
            title="اختبار شهر آب",
            scheduled_date=date(2026, 8, 18),
            actor=self.admin,
        )

        self.assertEqual(evaluation.scheduled_date, date(2026, 8, 1))
        self.assertIsNone(evaluation.evaluated_date)

    def test_grading_records_the_actual_day(self):
        evaluation = evaluation_create(
            student_id=self.student.id,
            title="اختبار شهر آب",
            scheduled_date=date(2026, 8, 1),
            actor=self.admin,
        )

        updated = evaluation_update(
            evaluation=evaluation,
            data={"status": Evaluation.Status.PASSED, "score": "90"},
            actor=self.admin,
        )

        self.assertEqual(updated.evaluated_date, date.today())

    def test_explicit_offline_grading_date_is_preserved(self):
        evaluation = evaluation_create(
            student_id=self.student.id,
            title="اختبار شهر آب",
            scheduled_date=date(2026, 8, 1),
            actor=self.admin,
        )
        grading_date = date(2026, 8, 18)

        updated = evaluation_update(
            evaluation=evaluation,
            data={
                "status": Evaluation.Status.PASSED,
                "score": "90",
                "evaluated_date": grading_date,
            },
            actor=self.admin,
        )

        self.assertEqual(updated.evaluated_date, grading_date)

    def test_old_evaluation_remains_editable_current_behavior(self):
        """Current-behavior anchor: NO age window is enforced on grade edits.

        The review flagged the absence of a 7-day (or any) edit window as an
        open product question. Until a rule is chosen, this pins today's
        behavior: an evaluation graded long ago stays editable. If a window
        is introduced later, this test must flip to assert the rejection.
        """
        evaluation = evaluation_create(
            student_id=self.student.id,
            title="اختبار قديم",
            scheduled_date=date(2026, 8, 1),
            actor=self.admin,
        )
        graded = evaluation_update(
            evaluation=evaluation,
            data={"status": Evaluation.Status.PASSED, "score": "80"},
            actor=self.admin,
        )
        old_date = date.today() - timedelta(days=60)
        Evaluation.objects.filter(id=graded.id).update(evaluated_date=old_date)
        evaluation.refresh_from_db()
        self.assertEqual(evaluation.evaluated_date, old_date)

        reedited = evaluation_update(
            evaluation=evaluation,
            data={"score": "95"},
            actor=self.admin,
        )
        self.assertEqual(str(reedited.score), "95")
