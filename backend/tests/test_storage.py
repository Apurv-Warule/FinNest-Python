"""Tests for FinNest local storage and reports. Uses built-in unittest."""
import tempfile
import unittest
from pathlib import Path
import main


class FinNestTests(unittest.TestCase):
    def test_profile_key_is_case_insensitive(self):
        self.assertEqual(main.profile_id_from_email("Person@example.com"), main.profile_id_from_email(" person@EXAMPLE.com "))

    def test_different_profiles_have_different_keys(self):
        self.assertNotEqual(main.profile_id_from_email("one@example.com"), main.profile_id_from_email("two@example.com"))

    def test_invalid_email_is_rejected(self):
        with self.assertRaises(ValueError):
            main.profile_id_from_email("not-an-email")

    def test_state_requires_spaces_list(self):
        with self.assertRaises(ValueError):
            main.validate_workspace_state({"profile": {}})

    def test_empty_spaces_is_valid(self):
        self.assertEqual(main.validate_workspace_state({"spaces": []}), {"spaces": []})

    def test_monthly_budgets_are_validated_and_preserved(self):
        state = {"spaces": [{"monthlyBudgets": {"2026-12": 650, "2027-01": 0}}]}
        self.assertEqual(main.validate_workspace_state(state), state)

    def test_invalid_monthly_budget_is_rejected(self):
        with self.assertRaises(ValueError):
            main.validate_workspace_state({"spaces": [{"monthlyBudgets": {"2026-13": 650}}]})
        with self.assertRaises(ValueError):
            main.validate_workspace_state({"spaces": [{"monthlyBudgets": {"2026-12": -450}}]})

    def test_json_file_round_trip(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "sample.json"
            sample = {"profile": {"name": "Example"}, "spaces": []}
            main.write_json_safely(path, sample)
            self.assertEqual(main.read_json_file(path), sample)

    def test_backup_and_restore(self):
        with tempfile.TemporaryDirectory() as folder:
            old_profiles, old_backups = main.PROFILE_FOLDER, main.BACKUP_FOLDER
            try:
                main.PROFILE_FOLDER = Path(folder) / "profiles"
                main.BACKUP_FOLDER = Path(folder) / "backups"
                sample = {
                    "profile": {"name": "Test", "email": "test@example.com"},
                    "spaces": [{
                        "id": "p1", "name": "Personal", "kind": "Personal",
                        "currency": "INR", "members": ["You"], "transactions": [],
                        "assets": [], "debts": [], "bills": []
                    }],
                    "theme": "light"
                }
                backup_name = main.create_backup("test@example.com", sample)
                restored = main.restore_backup("test@example.com", backup_name)
                self.assertEqual(restored["profile"]["name"], "Test")
            finally:
                main.PROFILE_FOLDER, main.BACKUP_FOLDER = old_profiles, old_backups

    def test_path_traversal_is_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            old_backups = main.BACKUP_FOLDER
            try:
                main.BACKUP_FOLDER = Path(folder) / "backups"
                with self.assertRaises(ValueError):
                    main.restore_backup("test@example.com", "../outside.json")
            finally:
                main.BACKUP_FOLDER = old_backups

    def test_transfer_is_separate_from_income_and_expense(self):
        sample = {"spaces": [{
            "name": "Personal", "currency": "INR",
            "transactions": [
                {"type": "expense", "amount": 100, "category": "Food", "date": "2026-01-01"},
                {"type": "income", "amount": 500, "category": "Salary", "date": "2026-01-01"},
                {"type": "transfer", "amount": 50, "category": "Move", "date": "2026-01-02"}
            ]
        }]}
        report = main.calculate_analytics(sample)
        self.assertEqual(report["expense_total"], 100)
        self.assertEqual(report["income_total"], 500)
        self.assertEqual(report["transfer_total"], 50)
        self.assertEqual(report["net_cash_flow"], 400)

    def test_budget_does_not_change_net_cash_flow(self):
        sample = {"spaces": [{
            "name": "Personal", "currency": "INR",
            "monthlyBudgets": {"2026-12": 650},
            "transactions": [
                {"type": "income", "amount": 1000, "category": "Salary", "date": "2026-12-01"},
                {"type": "expense", "amount": 1100, "category": "Food", "date": "2026-12-02"}
            ]
        }]}
        report = main.calculate_analytics(sample)
        self.assertEqual(report["net_cash_flow"], -100)
        self.assertEqual(report["expense_total"], 1100)


if __name__ == "__main__":
    unittest.main()
