from __future__ import annotations

import csv
import hmac
import io
import json
import math
import os
import re
import secrets
import sqlite3
from datetime import datetime, timedelta, timezone
from functools import wraps
from pathlib import Path
from urllib.parse import quote

from flask import (
    Flask,
    Response,
    abort,
    current_app,
    g,
    jsonify,
    redirect,
    render_template,
    request,
    session,
    url_for,
)
from werkzeug.security import check_password_hash, generate_password_hash
from werkzeug.middleware.proxy_fix import ProxyFix


# ---------------------------------------------------------------------------
# Small utilities
# ---------------------------------------------------------------------------

DEMO_CODE = "DEMO26"
DEMO_PIN = "2468"
CONTENT_SECURITY_POLICY = (
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data:; font-src 'self'; connect-src 'self'; media-src 'self'; "
    "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
)

CLASS_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
GROUP_NAMES = [
    "追光组",
    "星火组",
    "拾光组",
    "知行组",
    "远航组",
    "青禾组",
    "破浪组",
    "云帆组",
    "向阳组",
    "逐梦组",
    "启明组",
    "思辨组",
]


def utcnow() -> str:
    return (
        datetime.now(timezone.utc)
        .replace(microsecond=0)
        .isoformat()
        .replace("+00:00", "Z")
    )


def iso_before(**kwargs) -> str:
    return (
        (datetime.now(timezone.utc) - timedelta(**kwargs))
        .replace(microsecond=0)
        .isoformat()
        .replace("+00:00", "Z")
    )


def clean_text(value, max_length: int) -> str:
    if value is None:
        return ""
    text = str(value).replace("\x00", "")
    text = "".join(ch for ch in text if ch in "\r\n\t" or ord(ch) >= 32)
    text = re.sub(r"\s+", " ", text).strip()
    return text[:max_length]


def json_error(message: str, status: int = 400, **extra):
    payload = {"success": False, "error": message}
    payload.update(extra)
    return jsonify(payload), status


def is_safe_display_name(value: str) -> bool:
    """Names are plain text; reject markup/control characters at the boundary."""
    return bool(value) and not re.search(r"[<>\x00-\x1f\x7f]", value)


def is_strong_password(password: str) -> bool:
    """New classrooms need at least 8 characters with both letters and digits."""
    return (
        8 <= len(password) <= 64
        and any(ch.isalpha() for ch in password)
        and any(ch.isdigit() for ch in password)
        and not any(ch.isspace() for ch in password)
    )


def csv_safe_cell(value):
    """Prevent spreadsheet formula execution from exported text cells."""
    if isinstance(value, str) and re.match(r"^[\s]*[=+\-@\t\r]", value):
        return "'" + value
    return value


def ensure_csrf_token() -> str:
    token = session.get("csrf_token")
    if not isinstance(token, str) or len(token) < 20:
        token = secrets.token_urlsafe(32)
        session["csrf_token"] = token
    return token


def rotate_csrf_token() -> str:
    token = secrets.token_urlsafe(32)
    session["csrf_token"] = token
    return token


def parse_utc(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def current_client_ip() -> str:
    return (request.remote_addr or "unknown")[:64]


def recent_login_failures(db: sqlite3.Connection, code: str) -> list:
    lock_seconds = int(current_app.config.get("LOGIN_LOCK_SECONDS", 900))
    cutoff = iso_before(seconds=lock_seconds)
    max_attempts = int(current_app.config.get("LOGIN_MAX_ATTEMPTS", 5))
    return db.execute(
        """
        SELECT failed_at FROM login_attempts
        WHERE client_ip = ? AND classroom_code = ? AND failed_at >= ?
        ORDER BY failed_at DESC, id DESC LIMIT ?
        """,
        (current_client_ip(), code, cutoff, max_attempts),
    ).fetchall()


def login_lock_remaining(db: sqlite3.Connection, code: str) -> int:
    failures = recent_login_failures(db, code)
    max_attempts = int(current_app.config.get("LOGIN_MAX_ATTEMPTS", 5))
    if len(failures) < max_attempts:
        return 0
    lock_seconds = int(current_app.config.get("LOGIN_LOCK_SECONDS", 900))
    unlock_at = parse_utc(failures[0]["failed_at"]) + timedelta(seconds=lock_seconds)
    return max(0, math.ceil((unlock_at - datetime.now(timezone.utc)).total_seconds()))


def record_login_failure(db: sqlite3.Connection, code: str) -> None:
    db.execute(
        "INSERT INTO login_attempts (client_ip, classroom_code, failed_at) VALUES (?, ?, ?)",
        (current_client_ip(), code, utcnow()),
    )
    db.execute(
        "DELETE FROM login_attempts WHERE failed_at < ?", (iso_before(days=2),)
    )
    db.commit()


def clear_login_failures(db: sqlite3.Connection, code: str) -> None:
    db.execute(
        "DELETE FROM login_attempts WHERE client_ip = ? AND classroom_code = ?",
        (current_client_ip(), code),
    )
    db.commit()


def rate_limited_response(retry_after: int):
    wait_seconds = max(1, int(retry_after))
    waits_minutes = max(1, math.ceil(wait_seconds / 60))
    response = jsonify(
        {
            "success": False,
            "error": f"登录尝试次数过多，请在约 {waits_minutes} 分钟后再试。",
            "retry_after": wait_seconds,
        }
    )
    response.status_code = 429
    response.headers["Retry-After"] = str(wait_seconds)
    return response


def parse_student_names(raw) -> list[str]:
    """Accept a newline/comma separated string or a list, return unique names."""
    if isinstance(raw, list):
        pieces = raw
    elif isinstance(raw, str):
        pieces = re.split(r"[\n\r,，、;；]+", raw)
    else:
        pieces = []

    names: list[str] = []
    seen: set[str] = set()
    for piece in pieces:
        name = clean_text(piece, 24)
        if name and is_safe_display_name(name) and name not in seen:
            names.append(name)
            seen.add(name)
    return names


# ---------------------------------------------------------------------------
# Database
# ---------------------------------------------------------------------------


def get_db() -> sqlite3.Connection:
    if "db" not in g:
        database = current_app.config["DATABASE"]
        if database != ":memory:":
            Path(database).parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(database, timeout=20)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("PRAGMA busy_timeout = 5000")
        g.db = connection
    return g.db


def close_db(_exception=None):
    connection = g.pop("db", None)
    if connection is not None:
        connection.close()


def init_db():
    database = get_db()
    schema = current_app.open_resource("schema.sql").read().decode("utf-8")
    database.executescript(schema)
    database.commit()


def generate_class_code(db: sqlite3.Connection) -> str:
    for _ in range(50):
        code = "".join(secrets.choice(CLASS_CODE_ALPHABET) for _ in range(6))
        exists = db.execute(
            "SELECT 1 FROM classrooms WHERE code = ?", (code,)
        ).fetchone()
        if not exists:
            return code
    raise RuntimeError("Unable to generate a unique classroom code")


def new_student_token() -> str:
    return secrets.token_urlsafe(18)


def classroom_for_code(db: sqlite3.Connection, code: str):
    return db.execute(
        "SELECT * FROM classrooms WHERE code = ?", (clean_text(code, 12).upper(),)
    ).fetchone()


def current_teacher_class(db: sqlite3.Connection, code: str):
    classroom = classroom_for_code(db, code)
    teacher_classes = session.get("teacher_classes", [])
    if classroom is None or classroom["id"] not in teacher_classes:
        return None
    return classroom


def current_student(db: sqlite3.Connection, code: str, classroom):
    token = (session.get("student_classes") or {}).get(classroom["code"])
    if not token:
        return None
    return db.execute(
        "SELECT * FROM students WHERE classroom_id = ? AND token = ?",
        (classroom["id"], token),
    ).fetchone()


def teacher_api(view):
    @wraps(view)
    def wrapped(code, **kwargs):
        db = get_db()
        classroom = current_teacher_class(db, code)
        if classroom is None:
            return json_error("教师身份已失效，请重新登录课堂。", 401)
        return view(classroom, **kwargs)

    return wrapped


def student_api(view):
    @wraps(view)
    def wrapped(code, **kwargs):
        db = get_db()
        classroom = classroom_for_code(db, code)
        if classroom is None:
            return json_error("没有找到这个课堂，请检查课堂码。", 404)
        student = current_student(db, code, classroom)
        if student is None:
            return json_error("请先输入姓名加入课堂。", 401)
        return view(classroom, student, **kwargs)

    return wrapped


# ---------------------------------------------------------------------------
# State serializers / analytics
# ---------------------------------------------------------------------------


def serialize_students(db: sqlite3.Connection, classroom_id: int) -> list[dict]:
    rows = db.execute(
        "SELECT id, name, joined_at FROM students WHERE classroom_id = ? ORDER BY id",
        (classroom_id,),
    ).fetchall()
    return [dict(row) for row in rows]


def serialize_group_set(
    db: sqlite3.Connection, classroom_id: int, students: list[dict] | None = None
):
    group_set = db.execute(
        "SELECT * FROM group_sets WHERE classroom_id = ? ORDER BY id DESC LIMIT 1",
        (classroom_id,),
    ).fetchone()
    if group_set is None:
        return None

    students_by_id = {s["id"]: s for s in (students or [])}
    group_rows = db.execute(
        "SELECT id, name, position FROM groups WHERE set_id = ? ORDER BY position, id",
        (group_set["id"],),
    ).fetchall()
    members = db.execute(
        """
        SELECT gm.group_id, s.id, s.name
        FROM group_members gm
        JOIN students s ON s.id = gm.student_id
        WHERE gm.group_id IN (SELECT id FROM groups WHERE set_id = ?)
        """,
        (group_set["id"],),
    ).fetchall()
    members_by_group: dict[int, list[dict]] = {}
    for member in members:
        members_by_group.setdefault(member["group_id"], []).append(
            {"id": member["id"], "name": member["name"]}
        )

    groups = []
    for group in group_rows:
        group_members = members_by_group.get(group["id"], [])
        if not group_members and students_by_id:
            continue
        groups.append(
            {
                "id": group["id"],
                "name": group["name"],
                "position": group["position"],
                "members": group_members,
            }
        )
    return {
        "id": group_set["id"],
        "source": group_set["source"],
        "created_at": group_set["created_at"],
        "groups": groups,
    }


def serialize_sessions(
    db: sqlite3.Connection, classroom_id: int
) -> list[dict]:
    rows = db.execute(
        """
        SELECT * FROM attendance_sessions
        WHERE classroom_id = ?
        ORDER BY created_at DESC, id DESC
        """,
        (classroom_id,),
    ).fetchall()
    records = db.execute(
        """
        SELECT ar.session_id, ar.student_id, ar.checked_in_at, s.name AS student_name
        FROM attendance_records ar
        JOIN students s ON s.id = ar.student_id
        WHERE s.classroom_id = ?
        ORDER BY ar.checked_in_at, ar.rowid
        """,
        (classroom_id,),
    ).fetchall()
    records_by_session: dict[int, list[dict]] = {}
    for record in records:
        records_by_session.setdefault(record["session_id"], []).append(
            {
                "student_id": record["student_id"],
                "student_name": record["student_name"],
                "checked_in_at": record["checked_in_at"],
            }
        )

    sessions = []
    for row in rows:
        session_records = records_by_session.get(row["id"], [])
        sessions.append(
            {
                "id": row["id"],
                "title": row["title"],
                "code": row["code"],
                "is_open": bool(row["is_open"]),
                "created_at": row["created_at"],
                "closed_at": row["closed_at"],
                "present_count": len(session_records),
                "records": session_records,
            }
        )
    return sessions


def serialize_quizzes(db: sqlite3.Connection, classroom_id: int) -> list[dict]:
    quiz_rows = db.execute(
        "SELECT * FROM quizzes WHERE classroom_id = ? ORDER BY created_at DESC, id DESC",
        (classroom_id,),
    ).fetchall()
    answer_rows = db.execute(
        """
        SELECT a.quiz_id, a.student_id, a.choice_index, a.answered_at,
               s.name AS student_name
        FROM answers a
        JOIN students s ON s.id = a.student_id
        WHERE s.classroom_id = ?
        ORDER BY a.answered_at, a.rowid
        """,
        (classroom_id,),
    ).fetchall()
    answers_by_quiz: dict[int, list[dict]] = {}
    for answer in answer_rows:
        answers_by_quiz.setdefault(answer["quiz_id"], []).append(
            {
                "student_id": answer["student_id"],
                "student_name": answer["student_name"],
                "choice_index": answer["choice_index"],
                "answered_at": answer["answered_at"],
            }
        )

    quizzes = []
    for row in quiz_rows:
        options = json.loads(row["options_json"])
        quiz_answers = answers_by_quiz.get(row["id"], [])
        distribution = [0] * len(options)
        for answer in quiz_answers:
            if 0 <= answer["choice_index"] < len(options):
                distribution[answer["choice_index"]] += 1
        correct = sum(1 for a in quiz_answers if a["choice_index"] == row["correct_index"])
        quizzes.append(
            {
                "id": row["id"],
                "question": row["question"],
                "options": options,
                "correct_index": row["correct_index"],
                "status": row["status"],
                "created_at": row["created_at"],
                "closed_at": row["closed_at"],
                "answers": quiz_answers,
                "stats": {
                    "answered": len(quiz_answers),
                    "correct": correct,
                    "accuracy": round(100 * correct / len(quiz_answers), 1)
                    if quiz_answers
                    else 0,
                    "distribution": distribution,
                },
            }
        )
    return quizzes


def calculate_analytics(
    db: sqlite3.Connection,
    classroom_id: int,
    students: list[dict],
    sessions: list[dict],
    quizzes: list[dict],
) -> dict:
    student_count = len(students)
    session_count = len(sessions)
    quiz_count = len(quizzes)

    call_rows = db.execute(
        """
        SELECT student_id, COUNT(*) AS call_count, MAX(called_at) AS last_called_at
        FROM calls WHERE classroom_id = ? GROUP BY student_id
        """,
        (classroom_id,),
    ).fetchall()
    call_map = {
        row["student_id"]: {
            "count": row["call_count"],
            "last_called_at": row["last_called_at"],
        }
        for row in call_rows
    }

    attendance_map: dict[int, int] = {}
    total_present = 0
    for attendance in sessions:
        present_ids = {record["student_id"] for record in attendance["records"]}
        total_present += len(present_ids)
        for student_id in present_ids:
            attendance_map[student_id] = attendance_map.get(student_id, 0) + 1

    answer_map: dict[int, list[bool]] = {}
    total_answers = 0
    total_correct = 0
    for quiz in quizzes:
        for answer in quiz["answers"]:
            is_correct = answer["choice_index"] == quiz["correct_index"]
            answer_map.setdefault(answer["student_id"], []).append(is_correct)
            total_answers += 1
            total_correct += 1 if is_correct else 0

    student_stats = []
    for student in students:
        attendance_count = attendance_map.get(student["id"], 0)
        answers = answer_map.get(student["id"], [])
        correct_count = sum(1 for item in answers if item)
        attendance_rate = (
            round(100 * attendance_count / session_count, 1) if session_count else 0.0
        )
        quiz_participation = (
            round(100 * len(answers) / quiz_count, 1) if quiz_count else 0.0
        )
        accuracy = round(100 * correct_count / len(answers), 1) if answers else 0.0
        engagement = round(
            attendance_rate * 0.4 + quiz_participation * 0.3 + accuracy * 0.3, 1
        )
        if engagement >= 80:
            status = "excellent"
        elif engagement >= 60:
            status = "steady"
        else:
            status = "attention"
        call_info = call_map.get(student["id"], {})
        student_stats.append(
            {
                "student_id": student["id"],
                "name": student["name"],
                "attendance_count": attendance_count,
                "attendance_rate": attendance_rate,
                "answered_count": len(answers),
                "quiz_participation": quiz_participation,
                "correct_count": correct_count,
                "accuracy": accuracy,
                "call_count": call_info.get("count", 0),
                "last_called_at": call_info.get("last_called_at"),
                "engagement": engagement,
                "status": status,
            }
        )

    attendance_trend = []
    for attendance in reversed(sessions):
        rate = (
            round(100 * attendance["present_count"] / student_count, 1)
            if student_count
            else 0
        )
        attendance_trend.append(
            {
                "id": attendance["id"],
                "title": attendance["title"],
                "created_at": attendance["created_at"],
                "present": attendance["present_count"],
                "total": student_count,
                "rate": rate,
            }
        )

    quiz_trend = []
    for quiz in reversed(quizzes):
        answered = quiz["stats"]["answered"]
        quiz_trend.append(
            {
                "id": quiz["id"],
                "question": quiz["question"],
                "created_at": quiz["created_at"],
                "answered": answered,
                "total": student_count,
                "participation": round(100 * answered / student_count, 1)
                if student_count
                else 0,
                "accuracy": quiz["stats"]["accuracy"],
            }
        )

    attendance_rate = (
        round(100 * total_present / (student_count * session_count), 1)
        if student_count and session_count
        else 0.0
    )
    quiz_participation = (
        round(100 * total_answers / (student_count * quiz_count), 1)
        if student_count and quiz_count
        else 0.0
    )
    quiz_accuracy = round(100 * total_correct / total_answers, 1) if total_answers else 0.0
    attention_count = sum(1 for item in student_stats if item["status"] == "attention")
    average_engagement = (
        round(sum(item["engagement"] for item in student_stats) / student_count, 1)
        if student_count
        else 0.0
    )
    latest_attendance = None
    if sessions:
        latest = sessions[0]
        latest_attendance = {
            "session_id": latest["id"],
            "title": latest["title"],
            "present": latest["present_count"],
            "total": student_count,
            "rate": round(100 * latest["present_count"] / student_count, 1)
            if student_count
            else 0,
            "is_open": latest["is_open"],
        }

    return {
        "student_count": student_count,
        "session_count": session_count,
        "quiz_count": quiz_count,
        "attendance_rate": attendance_rate,
        "quiz_participation": quiz_participation,
        "quiz_accuracy": quiz_accuracy,
        "total_answers": total_answers,
        "total_correct": total_correct,
        "average_engagement": average_engagement,
        "attention_count": attention_count,
        "latest_attendance": latest_attendance,
        "attendance_trend": attendance_trend,
        "quiz_trend": quiz_trend,
        "students": sorted(student_stats, key=lambda item: item["engagement"]),
        "top_students": sorted(
            student_stats, key=lambda item: item["engagement"], reverse=True
        )[:3],
    }


def build_teacher_state(db: sqlite3.Connection, classroom) -> dict:
    students = serialize_students(db, classroom["id"])
    sessions = serialize_sessions(db, classroom["id"])
    quizzes = serialize_quizzes(db, classroom["id"])
    group_set = serialize_group_set(db, classroom["id"], students)
    calls = [
        dict(row)
        for row in db.execute(
            """
            SELECT c.id, c.student_id, s.name AS student_name, c.called_at
            FROM calls c JOIN students s ON s.id = c.student_id
            WHERE c.classroom_id = ?
            ORDER BY c.called_at DESC, c.id DESC LIMIT 40
            """,
            (classroom["id"],),
        ).fetchall()
    ]
    analytics = calculate_analytics(
        db, classroom["id"], students, sessions, quizzes
    )
    return {
        "classroom": {
            "id": classroom["id"],
            "code": classroom["code"],
            "name": classroom["name"],
            "teacher_name": classroom["teacher_name"],
            "created_at": classroom["created_at"],
            "is_demo": classroom["code"] == DEMO_CODE,
        },
        "students": students,
        "attendance_sessions": sessions,
        "group_set": group_set,
        "quizzes": quizzes,
        "calls": calls,
        "analytics": analytics,
        "server_time": utcnow(),
    }


def build_student_state(
    db: sqlite3.Connection, classroom, student
) -> dict:
    student_id = student["id"]
    students_count = db.execute(
        "SELECT COUNT(*) FROM students WHERE classroom_id = ?", (classroom["id"],)
    ).fetchone()[0]

    attendance_row = db.execute(
        """
        SELECT * FROM attendance_sessions
        WHERE classroom_id = ?
        ORDER BY is_open DESC, created_at DESC, id DESC LIMIT 1
        """,
        (classroom["id"],),
    ).fetchone()
    attendance = None
    if attendance_row is not None:
        record = db.execute(
            "SELECT * FROM attendance_records WHERE session_id = ? AND student_id = ?",
            (attendance_row["id"], student_id),
        ).fetchone()
        present_count = db.execute(
            "SELECT COUNT(*) FROM attendance_records WHERE session_id = ?",
            (attendance_row["id"],),
        ).fetchone()[0]
        attendance = {
            "id": attendance_row["id"],
            "title": attendance_row["title"],
            "code": attendance_row["code"],
            "is_open": bool(attendance_row["is_open"]),
            "created_at": attendance_row["created_at"],
            "closed_at": attendance_row["closed_at"],
            "checked_in": record is not None,
            "checked_in_at": record["checked_in_at"] if record else None,
            "present_count": present_count,
            "total_students": students_count,
        }

    quiz_row = db.execute(
        """
        SELECT * FROM quizzes WHERE classroom_id = ?
        ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, created_at DESC, id DESC
        LIMIT 1
        """,
        (classroom["id"],),
    ).fetchone()
    quiz = None
    if quiz_row is not None:
        options = json.loads(quiz_row["options_json"])
        answer_row = db.execute(
            "SELECT choice_index, answered_at FROM answers WHERE quiz_id = ? AND student_id = ?",
            (quiz_row["id"], student_id),
        ).fetchone()
        answered = answer_row is not None
        answered_count = db.execute(
            "SELECT COUNT(*) FROM answers WHERE quiz_id = ?", (quiz_row["id"],)
        ).fetchone()[0]
        quiz = {
            "id": quiz_row["id"],
            "question": quiz_row["question"],
            "options": options,
            "status": quiz_row["status"],
            "created_at": quiz_row["created_at"],
            "closed_at": quiz_row["closed_at"],
            "answered": answered,
            "my_choice": answer_row["choice_index"] if answer_row else None,
            "answered_at": answer_row["answered_at"] if answer_row else None,
            "answered_count": answered_count,
            "total_students": students_count,
        }
        if quiz_row["status"] == "closed":
            quiz["correct_index"] = quiz_row["correct_index"]
            if answer_row is not None:
                quiz["is_correct"] = answer_row["choice_index"] == quiz_row["correct_index"]

    group_membership = db.execute(
        """
        SELECT g.id, g.name, g.position, gs.created_at, gs.source
        FROM group_members gm
        JOIN groups g ON g.id = gm.group_id
        JOIN group_sets gs ON gs.id = g.set_id
        WHERE gm.student_id = ? AND gs.id = (
            SELECT MAX(id) FROM group_sets WHERE classroom_id = ?
        )
        """,
        (student_id, classroom["id"]),
    ).fetchone()
    group = None
    if group_membership is not None:
        members = db.execute(
            """
            SELECT s.id, s.name FROM group_members gm
            JOIN students s ON s.id = gm.student_id
            WHERE gm.group_id = ? ORDER BY s.id
            """,
            (group_membership["id"],),
        ).fetchall()
        group = {
            "id": group_membership["id"],
            "name": group_membership["name"],
            "position": group_membership["position"],
            "created_at": group_membership["created_at"],
            "members": [dict(row) for row in members],
        }

    last_call_row = db.execute(
        """
        SELECT c.called_at, s.id AS student_id, s.name AS student_name
        FROM calls c JOIN students s ON s.id = c.student_id
        WHERE c.classroom_id = ?
        ORDER BY c.called_at DESC, c.id DESC LIMIT 1
        """,
        (classroom["id"],),
    ).fetchone()
    last_call = None
    if last_call_row is not None:
        last_call = {
            "student_id": last_call_row["student_id"],
            "student_name": last_call_row["student_name"],
            "called_at": last_call_row["called_at"],
            "is_me": last_call_row["student_id"] == student_id,
        }
    my_call_count = db.execute(
        "SELECT COUNT(*) FROM calls WHERE classroom_id = ? AND student_id = ?",
        (classroom["id"], student_id),
    ).fetchone()[0]

    attendance_count = db.execute(
        """
        SELECT COUNT(*) FROM attendance_records ar
        JOIN attendance_sessions a ON a.id = ar.session_id
        WHERE a.classroom_id = ? AND ar.student_id = ?
        """,
        (classroom["id"], student_id),
    ).fetchone()[0]
    session_count = db.execute(
        "SELECT COUNT(*) FROM attendance_sessions WHERE classroom_id = ?",
        (classroom["id"],),
    ).fetchone()[0]

    return {
        "classroom": {
            "code": classroom["code"],
            "name": classroom["name"],
            "teacher_name": classroom["teacher_name"],
        },
        "student": {"id": student_id, "name": student["name"]},
        "students_count": students_count,
        "attendance": attendance,
        "quiz": quiz,
        "group": group,
        "last_call": last_call,
        "my_call_count": my_call_count,
        "attendance_count": attendance_count,
        "session_count": session_count,
        "server_time": utcnow(),
    }


# ---------------------------------------------------------------------------
# Demo data
# ---------------------------------------------------------------------------


DEMO_STUDENTS = [
    "陈思远",
    "林知夏",
    "周予安",
    "许嘉禾",
    "沈星澄",
    "陆景行",
    "苏念",
    "顾清欢",
    "江屿",
    "温言",
    "宋时雨",
    "叶语桐",
    "程亦舟",
    "夏沐阳",
    "唐可欣",
    "韩泽宇",
    "秦悦",
    "方书瑶",
    "何嘉树",
    "白若溪",
    "罗一鸣",
    "谢云舒",
    "梁梓涵",
    "高子墨",
    "孟诗涵",
    "赵明朗",
    "邱宇航",
    "蔡欣怡",
    "贺子轩",
    "姜雨萌",
    "冯乐瑶",
    "杜浩然",
    "徐若宁",
    "郑可馨",
    "卢俊熙",
    "丁婉清",
]


def seed_demo(force: bool = False):
    """Create a rich, ready-to-explore demonstration classroom."""
    import random

    db = get_db()
    existing = db.execute(
        "SELECT id FROM classrooms WHERE code = ?", (DEMO_CODE,)
    ).fetchone()
    if existing is not None and not force:
        return existing["id"]
    if existing is not None:
        db.execute("DELETE FROM classrooms WHERE id = ?", (existing["id"],))
        db.commit()

    rng = random.Random(20261230)
    created_at = iso_before(days=35)
    cursor = db.execute(
        "INSERT INTO classrooms (code, name, teacher_name, pin_hash, created_at) VALUES (?, ?, ?, ?, ?)",
        (
            DEMO_CODE,
            "高一（3）班 · 信息技术",
            "陈老师",
            generate_password_hash(DEMO_PIN),
            created_at,
        ),
    )
    classroom_id = cursor.lastrowid

    student_ids: list[int] = []
    for index, name in enumerate(DEMO_STUDENTS):
        joined_at = iso_before(days=34, minutes=index)
        inserted = db.execute(
            "INSERT INTO students (classroom_id, name, token, joined_at) VALUES (?, ?, ?, ?)",
            (classroom_id, name, new_student_token(), joined_at),
        )
        student_ids.append(inserted.lastrowid)

    def add_attendance(title: str, code: str, days_ago: int | None, minutes_ago: int | None, present_count: int, is_open: bool):
        created = (
            iso_before(days=days_ago) if days_ago is not None else iso_before(minutes=minutes_ago)
        )
        session_cursor = db.execute(
            "INSERT INTO attendance_sessions (classroom_id, title, code, is_open, created_at, closed_at) VALUES (?, ?, ?, ?, ?, ?)",
            (
                classroom_id,
                title,
                code,
                1 if is_open else 0,
                created,
                None if is_open else created,
            ),
        )
        session_id = session_cursor.lastrowid
        present_indexes = sorted(rng.sample(range(len(student_ids)), present_count))
        for offset, index in enumerate(present_indexes):
            checked_in_at = (
                datetime.fromisoformat(created.replace("Z", "+00:00"))
                + timedelta(seconds=25 + offset * 9)
            ).replace(microsecond=0).isoformat().replace("+00:00", "Z")
            db.execute(
                "INSERT INTO attendance_records (session_id, student_id, checked_in_at) VALUES (?, ?, ?)",
                (session_id, student_ids[index], checked_in_at),
            )

    add_attendance("第 3 周 · 课堂签到", "2941", 21, None, 32, False)
    add_attendance("第 4 周 · 课堂签到", "5817", 14, None, 33, False)
    add_attendance("第 5 周 · 课堂签到", "3608", 7, None, 34, False)
    add_attendance("今天 · 课堂签到", "7314", None, 45, 33, True)

    # A ready-made grouping so every view has something meaningful to show.
    group_set_cursor = db.execute(
        "INSERT INTO group_sets (classroom_id, source, created_at) VALUES (?, 'all', ?)",
        (classroom_id, iso_before(days=2)),
    )
    group_set_id = group_set_cursor.lastrowid
    shuffled_ids = student_ids[:]
    rng.shuffle(shuffled_ids)
    group_count = math.ceil(len(shuffled_ids) / 4)
    base, remainder = divmod(len(shuffled_ids), group_count)
    cursor_index = 0
    for group_index in range(group_count):
        group_size = base + (1 if group_index < remainder else 0)
        members = shuffled_ids[cursor_index : cursor_index + group_size]
        cursor_index += group_size
        group_name = (
            GROUP_NAMES[group_index]
            if group_index < len(GROUP_NAMES)
            else f"第 {group_index + 1} 组"
        )
        group_cursor = db.execute(
            "INSERT INTO groups (set_id, name, position) VALUES (?, ?, ?)",
            (group_set_id, group_name, group_index + 1),
        )
        group_id = group_cursor.lastrowid
        for student_id in members:
            db.execute(
                "INSERT INTO group_members (group_id, student_id) VALUES (?, ?)",
                (group_id, student_id),
            )

    quizzes = [
        {
            "question": "在 Python 中，下面哪一个表示列表？",
            "options": ["[1, 2, 3]", "(1, 2, 3)", "{1: 2}", "<1, 2, 3>"],
            "correct_index": 0,
            "days_ago": 20,
            "answered": 32,
            "accuracy": 0.84,
        },
        {
            "question": "IPv4 地址的长度是多少位？",
            "options": ["16 位", "32 位", "64 位", "128 位"],
            "correct_index": 1,
            "days_ago": 13,
            "answered": 31,
            "accuracy": 0.77,
        },
        {
            "question": "下列哪一项最能体现人工智能的“学习”能力？",
            "options": [
                "把同一段文字复制到另一张幻灯片",
                "根据历史数据不断调整预测模型",
                "把显示器亮度提高到 100%",
                "将电脑按时关机",
            ],
            "correct_index": 1,
            "days_ago": 6,
            "answered": 33,
            "accuracy": 0.88,
        },
        {
            "question": "小组合作时，下面哪种做法最有助于提高效率？",
            "options": [
                "一个人包办全部任务，其他人等待",
                "先不做计划，边做边看",
                "明确分工，并把任务拆成可检查的小步骤",
                "遇到分歧时直接放弃讨论",
            ],
            "correct_index": 2,
            "days_ago": None,
            "minutes_ago": 20,
            "answered": 18,
            "accuracy": 0.78,
        },
    ]
    for index, quiz in enumerate(quizzes):
        created = (
            iso_before(days=quiz["days_ago"])
            if quiz.get("days_ago") is not None
            else iso_before(minutes=quiz["minutes_ago"])
        )
        is_open = index == len(quizzes) - 1
        cursor = db.execute(
            """
            INSERT INTO quizzes (classroom_id, question, options_json, correct_index, status, created_at, closed_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                classroom_id,
                quiz["question"],
                json.dumps(quiz["options"], ensure_ascii=False),
                quiz["correct_index"],
                "open" if is_open else "closed",
                created,
                None if is_open else created,
            ),
        )
        quiz_id = cursor.lastrowid
        respondents = rng.sample(student_ids, quiz["answered"])
        for offset, student_id in enumerate(respondents):
            if rng.random() < quiz["accuracy"]:
                choice = quiz["correct_index"]
            else:
                wrong_choices = [
                    option
                    for option in range(len(quiz["options"]))
                    if option != quiz["correct_index"]
                ]
                choice = rng.choice(wrong_choices)
            answered_at = (
                datetime.fromisoformat(created.replace("Z", "+00:00"))
                + timedelta(seconds=40 + offset * 17)
            ).replace(microsecond=0).isoformat().replace("+00:00", "Z")
            db.execute(
                "INSERT INTO answers (quiz_id, student_id, choice_index, answered_at) VALUES (?, ?, ?, ?)",
                (quiz_id, student_id, choice, answered_at),
            )

    # Calls are drawn from the least-called pool, mirroring the real fairness mode.
    call_counts = {student_id: 0 for student_id in student_ids}
    for index in range(16):
        lowest = min(call_counts.values())
        pool = [sid for sid, count in call_counts.items() if count == lowest]
        chosen = rng.choice(pool)
        call_counts[chosen] += 1
        called_at = iso_before(days=max(1, 17 - index), minutes=index * 3)
        db.execute(
            "INSERT INTO calls (classroom_id, student_id, called_at) VALUES (?, ?, ?)",
            (classroom_id, chosen, called_at),
        )

    db.commit()
    return classroom_id


# ---------------------------------------------------------------------------
# Application factory
# ---------------------------------------------------------------------------


def create_app(test_config: dict | None = None) -> Flask:
    app = Flask(__name__, instance_relative_config=True)
    app.json.ensure_ascii = False
    default_database = os.environ.get(
        "CLASSFLOW_DB", str(Path(app.instance_path) / "classflow.sqlite")
    )
    app.config.from_mapping(
        SECRET_KEY=os.environ.get(
            "SECRET_KEY", "classflow-local-dev-key-change-this-in-production"
        ),
        DATABASE=os.environ.get("CLASSFLOW_DB", default_database),
        SEED_DEMO=os.environ.get("SEED_DEMO", "1").lower()
        not in {"0", "false", "no", "off"},
        MAX_CONTENT_LENGTH=256 * 1024,
        SESSION_COOKIE_NAME="classflow_session",
        SESSION_COOKIE_SAMESITE="Lax",
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SECURE=os.environ.get("COOKIE_SECURE", "0").lower()
        in {"1", "true", "yes", "on"},
        CSRF_ENABLED=True,
        TRUST_PROXY=os.environ.get("TRUST_PROXY", "0").lower()
        in {"1", "true", "yes", "on"},
        LOGIN_MAX_ATTEMPTS=5,
        LOGIN_LOCK_SECONDS=900,
    )
    if test_config:
        app.config.update(test_config)

    if app.config["DATABASE"] != ":memory:":
        Path(app.config["DATABASE"]).parent.mkdir(parents=True, exist_ok=True)

    app.teardown_appcontext(close_db)
    if app.config.get("TRUST_PROXY"):
        app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)

    with app.app_context():
        init_db()
        if app.config.get("SEED_DEMO", True):
            seed_demo()

    register_routes(app)
    return app


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


def register_routes(app: Flask):
    @app.context_processor
    def inject_csrf_token():
        return {"csrf_token": ensure_csrf_token}

    @app.before_request
    def csrf_protect():
        if not current_app.config.get("CSRF_ENABLED", True):
            return None
        if request.method not in {"POST", "PUT", "PATCH", "DELETE"}:
            return None
        expected = session.get("csrf_token")
        supplied = request.headers.get("X-CSRF-Token") or request.form.get("csrf_token")
        if (
            not expected
            or not supplied
            or not hmac.compare_digest(str(expected), str(supplied))
        ):
            if request.path.startswith("/api/"):
                return json_error("安全校验失败，请刷新页面后再试。", 403)
            abort(403)
        return None

    @app.after_request
    def add_security_headers(response):
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Content-Security-Policy", CONTENT_SECURITY_POLICY)
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        response.headers.setdefault(
            "Permissions-Policy",
            "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
        )
        response.headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")
        response.headers.setdefault("Cross-Origin-Resource-Policy", "same-origin")
        if request.is_secure:
            response.headers.setdefault(
                "Strict-Transport-Security", "max-age=31536000; includeSubDomains"
            )
        if not request.path.startswith("/static/"):
            response.headers.setdefault("Cache-Control", "no-store")
        return response

    # ----- pages ----------------------------------------------------------

    @app.get("/")
    def landing():
        return render_template("index.html")

    @app.get("/join")
    def join_page():
        return render_template("join.html")

    @app.get("/teacher/login")
    def teacher_login_page():
        return render_template("login.html")

    @app.get("/teacher")
    def teacher_home():
        ids = session.get("teacher_classes", [])
        if ids:
            db = get_db()
            for classroom_id in reversed(ids):
                classroom = db.execute(
                    "SELECT code FROM classrooms WHERE id = ?", (classroom_id,)
                ).fetchone()
                if classroom:
                    return redirect(url_for("teacher_page", code=classroom["code"]))
        return redirect(url_for("teacher_login_page"))

    @app.get("/teacher/<code>")
    def teacher_page(code):
        db = get_db()
        classroom = classroom_for_code(db, code)
        if classroom is None:
            abort(404)
        if current_teacher_class(db, code) is None:
            return redirect(url_for("teacher_login_page", code=classroom["code"]))
        return render_template("teacher.html")

    @app.get("/student")
    def student_page():
        return render_template("student.html")

    @app.get("/demo")
    def demo_entry():
        db = get_db()
        classroom = classroom_for_code(db, DEMO_CODE)
        if classroom is None:
            seed_demo()
            classroom = classroom_for_code(db, DEMO_CODE)
        teacher_classes = list(session.get("teacher_classes", []))
        if classroom["id"] not in teacher_classes:
            teacher_classes.append(classroom["id"])
        session["teacher_classes"] = teacher_classes[-20:]
        return redirect(url_for("teacher_page", code=DEMO_CODE))

    @app.get("/api/health")
    def health():
        get_db().execute("SELECT 1").fetchone()
        return jsonify({"ok": True, "service": "classflow"})

    # ----- classroom creation / auth -------------------------------------

    @app.post("/api/classrooms")
    def create_classroom():
        data = request.get_json(silent=True) or {}
        name = clean_text(data.get("name"), 40)
        teacher_name = clean_text(data.get("teacher_name"), 20)
        pin = str(data.get("pin", "")).strip()
        if not name:
            return json_error("请填写课堂名称。")
        if not is_safe_display_name(name):
            return json_error("课堂名称不能包含 < 或 > 等 HTML 字符。")
        if not teacher_name:
            return json_error("请填写教师称呼。")
        if not is_safe_display_name(teacher_name):
            return json_error("教师称呼不能包含 < 或 > 等 HTML 字符。")
        if not is_strong_password(pin):
            return json_error("管理密码至少 8 位，且需同时包含字母和数字。")

        names = parse_student_names(data.get("students", ""))
        if len(names) > 300:
            return json_error("一次最多导入 300 名学生。")

        db = get_db()
        code = generate_class_code(db)
        cursor = db.execute(
            "INSERT INTO classrooms (code, name, teacher_name, pin_hash, created_at) VALUES (?, ?, ?, ?, ?)",
            (code, name, teacher_name, generate_password_hash(pin), utcnow()),
        )
        classroom_id = cursor.lastrowid
        for student_name in names:
            db.execute(
                "INSERT INTO students (classroom_id, name, token, joined_at) VALUES (?, ?, ?, ?)",
                (classroom_id, student_name, new_student_token(), utcnow()),
            )
        db.commit()

        teacher_classes = list(session.get("teacher_classes", []))
        teacher_classes.append(classroom_id)
        session["teacher_classes"] = teacher_classes[-20:]
        rotate_csrf_token()
        return (
            jsonify(
                {
                    "success": True,
                    "code": code,
                    "teacher_url": url_for("teacher_page", code=code),
                    "classroom_name": name,
                    "students_added": len(names),
                }
            ),
            201,
        )

    @app.post("/api/teacher/login")
    def teacher_login():
        data = request.get_json(silent=True) or {}
        code = clean_text(data.get("code"), 12).upper()
        pin = str(data.get("pin", ""))[:128].strip()
        db = get_db()
        retry_after = login_lock_remaining(db, code)
        if retry_after:
            return rate_limited_response(retry_after)
        classroom = classroom_for_code(db, code)
        if classroom is None or not check_password_hash(classroom["pin_hash"], pin):
            record_login_failure(db, code)
            retry_after = login_lock_remaining(db, code)
            if retry_after:
                return rate_limited_response(retry_after)
            remaining = int(current_app.config.get("LOGIN_MAX_ATTEMPTS", 5)) - len(
                recent_login_failures(db, code)
            )
            return json_error(
                f"课堂码或管理密码不正确。还可尝试 {max(0, remaining)} 次。",
                401,
                attempts_remaining=max(0, remaining),
            )
        clear_login_failures(db, code)
        teacher_classes = list(session.get("teacher_classes", []))
        if classroom["id"] not in teacher_classes:
            teacher_classes.append(classroom["id"])
        session["teacher_classes"] = teacher_classes[-20:]
        rotate_csrf_token()
        return jsonify(
            {
                "success": True,
                "code": classroom["code"],
                "teacher_url": url_for("teacher_page", code=classroom["code"]),
            }
        )

    @app.post("/api/teacher/logout")
    def teacher_logout():
        session.pop("teacher_classes", None)
        rotate_csrf_token()
        return jsonify({"success": True})

    @app.post("/api/demo/reset")
    def demo_reset():
        db = get_db()
        classroom = classroom_for_code(db, DEMO_CODE)
        if classroom is None or classroom["id"] not in session.get("teacher_classes", []):
            return json_error("请先进入演示课堂，再重置演示数据。", 401)
        new_id = seed_demo(force=True)
        teacher_classes = [
            item for item in session.get("teacher_classes", []) if item != classroom["id"]
        ]
        teacher_classes.append(new_id)
        session["teacher_classes"] = teacher_classes[-20:]
        return jsonify({"success": True, "code": DEMO_CODE})

    # ----- teacher state & roster ----------------------------------------

    @app.get("/api/classrooms/<code>/teacher-state")
    @teacher_api
    def teacher_state(classroom):
        return jsonify({"success": True, **build_teacher_state(get_db(), classroom)})

    @app.post("/api/classrooms/<code>/students")
    @teacher_api
    def add_students(classroom):
        data = request.get_json(silent=True) or {}
        names = parse_student_names(data.get("students", ""))
        if not names:
            return json_error("请粘贴或输入至少一名学生。")
        if len(names) > 300:
            return json_error("一次最多导入 300 名学生。")
        db = get_db()
        existing = {
            row["name"]
            for row in db.execute(
                "SELECT name FROM students WHERE classroom_id = ?", (classroom["id"],)
            ).fetchall()
        }
        added = []
        skipped = []
        for name in names:
            if name in existing:
                skipped.append(name)
                continue
            db.execute(
                "INSERT INTO students (classroom_id, name, token, joined_at) VALUES (?, ?, ?, ?)",
                (classroom["id"], name, new_student_token(), utcnow()),
            )
            existing.add(name)
            added.append(name)
        db.commit()
        return jsonify(
            {
                "success": True,
                "added": len(added),
                "skipped": skipped,
                "state": build_teacher_state(db, classroom),
            }
        )

    # ----- student join / state ------------------------------------------

    @app.post("/api/classrooms/<code>/join")
    def join_classroom(code):
        db = get_db()
        classroom = classroom_for_code(db, code)
        if classroom is None:
            return json_error("没有找到这个课堂，请检查课堂码。", 404)
        data = request.get_json(silent=True) or {}
        name = clean_text(data.get("name"), 24)
        if not name:
            return json_error("请输入你的姓名。")
        if not is_safe_display_name(name):
            return json_error("姓名不能包含 < 或 > 等 HTML 字符。")
        student = db.execute(
            "SELECT * FROM students WHERE classroom_id = ? AND name = ?",
            (classroom["id"], name),
        ).fetchone()
        if student is None:
            if len(name) < 2:
                return json_error("姓名至少需要 2 个字符。")
            cursor = db.execute(
                "INSERT INTO students (classroom_id, name, token, joined_at) VALUES (?, ?, ?, ?)",
                (classroom["id"], name, new_student_token(), utcnow()),
            )
            db.commit()
            student = db.execute(
                "SELECT * FROM students WHERE id = ?", (cursor.lastrowid,)
            ).fetchone()
        student_classes = dict(session.get("student_classes") or {})
        student_classes[classroom["code"]] = student["token"]
        session["student_classes"] = student_classes
        rotate_csrf_token()
        return jsonify(
            {
                "success": True,
                "code": classroom["code"],
                "student": {"id": student["id"], "name": student["name"]},
                "student_url": url_for("student_page", code=classroom["code"]),
            }
        )

    @app.get("/api/classrooms/<code>/student-state")
    @student_api
    def student_state(classroom, student):
        return jsonify(
            {"success": True, **build_student_state(get_db(), classroom, student)}
        )

    @app.post("/api/classrooms/<code>/attendance/checkin")
    @student_api
    def student_checkin(classroom, student):
        data = request.get_json(silent=True) or {}
        try:
            session_id = int(data.get("session_id"))
        except (TypeError, ValueError):
            return json_error("签到场次无效。")
        db = get_db()
        attendance = db.execute(
            "SELECT * FROM attendance_sessions WHERE id = ? AND classroom_id = ?",
            (session_id, classroom["id"]),
        ).fetchone()
        if attendance is None:
            return json_error("签到场次不存在。", 404)
        if not attendance["is_open"]:
            return json_error("这次签到已经结束啦。", 409)
        db.execute(
            "INSERT OR IGNORE INTO attendance_records (session_id, student_id, checked_in_at) VALUES (?, ?, ?)",
            (session_id, student["id"], utcnow()),
        )
        db.commit()
        return jsonify(
            {"success": True, **build_student_state(db, classroom, student)}
        )

    @app.post("/api/classrooms/<code>/quizzes/<int:quiz_id>/answer")
    @student_api
    def student_answer(classroom, student, quiz_id):
        data = request.get_json(silent=True) or {}
        db = get_db()
        quiz = db.execute(
            "SELECT * FROM quizzes WHERE id = ? AND classroom_id = ?",
            (quiz_id, classroom["id"]),
        ).fetchone()
        if quiz is None:
            return json_error("题目不存在。", 404)
        if quiz["status"] != "open":
            return json_error("这道题已经收卷，不能再提交。", 409)
        try:
            choice_index = int(data.get("choice_index"))
        except (TypeError, ValueError):
            return json_error("请选择一个选项。")
        options = json.loads(quiz["options_json"])
        if choice_index < 0 or choice_index >= len(options):
            return json_error("选项无效。")
        try:
            db.execute(
                "INSERT INTO answers (quiz_id, student_id, choice_index, answered_at) VALUES (?, ?, ?, ?)",
                (quiz_id, student["id"], choice_index, utcnow()),
            )
            db.commit()
        except sqlite3.IntegrityError:
            return json_error("你已经提交过答案啦。", 409)
        return jsonify(
            {"success": True, **build_student_state(db, classroom, student)}
        )

    # ----- attendance -----------------------------------------------------

    @app.post("/api/classrooms/<code>/attendance/start")
    @teacher_api
    def start_attendance(classroom):
        data = request.get_json(silent=True) or {}
        title = clean_text(data.get("title") or "随堂签到", 50)
        if not title:
            title = "随堂签到"
        db = get_db()
        now = utcnow()
        db.execute(
            "UPDATE attendance_sessions SET is_open = 0, closed_at = ? WHERE classroom_id = ? AND is_open = 1",
            (now, classroom["id"]),
        )
        code = str(secrets.randbelow(9000) + 1000)
        db.execute(
            "INSERT INTO attendance_sessions (classroom_id, title, code, is_open, created_at) VALUES (?, ?, ?, 1, ?)",
            (classroom["id"], title, code, now),
        )
        db.commit()
        return jsonify(
            {"success": True, "state": build_teacher_state(db, classroom)}
        )

    @app.post("/api/classrooms/<code>/attendance/<int:session_id>/close")
    @teacher_api
    def close_attendance(classroom, session_id):
        db = get_db()
        attendance = db.execute(
            "SELECT * FROM attendance_sessions WHERE id = ? AND classroom_id = ?",
            (session_id, classroom["id"]),
        ).fetchone()
        if attendance is None:
            return json_error("签到场次不存在。", 404)
        if attendance["is_open"]:
            db.execute(
                "UPDATE attendance_sessions SET is_open = 0, closed_at = ? WHERE id = ?",
                (utcnow(), session_id),
            )
            db.commit()
        return jsonify(
            {"success": True, "state": build_teacher_state(db, classroom)}
        )

    @app.post("/api/classrooms/<code>/attendance/<int:session_id>/students/<int:student_id>")
    @teacher_api
    def toggle_attendance(classroom, session_id, student_id):
        db = get_db()
        attendance = db.execute(
            "SELECT * FROM attendance_sessions WHERE id = ? AND classroom_id = ?",
            (session_id, classroom["id"]),
        ).fetchone()
        student = db.execute(
            "SELECT * FROM students WHERE id = ? AND classroom_id = ?",
            (student_id, classroom["id"]),
        ).fetchone()
        if attendance is None or student is None:
            return json_error("签到场次或学生不存在。", 404)
        data = request.get_json(silent=True) or {}
        present = bool(data.get("present", True))
        if present:
            db.execute(
                "INSERT OR IGNORE INTO attendance_records (session_id, student_id, checked_in_at) VALUES (?, ?, ?)",
                (session_id, student_id, utcnow()),
            )
        else:
            db.execute(
                "DELETE FROM attendance_records WHERE session_id = ? AND student_id = ?",
                (session_id, student_id),
            )
        db.commit()
        return jsonify(
            {"success": True, "state": build_teacher_state(db, classroom)}
        )

    # ----- grouping -------------------------------------------------------

    @app.post("/api/classrooms/<code>/groups")
    @teacher_api
    def create_groups(classroom):
        data = request.get_json(silent=True) or {}
        try:
            size = int(data.get("size", 4))
        except (TypeError, ValueError):
            return json_error("分组人数需要是数字。")
        if size < 2 or size > 8:
            return json_error("每组人数需在 2–8 人之间。")
        source = data.get("source", "all")
        if source not in {"all", "present"}:
            return json_error("分组范围无效。")

        db = get_db()
        if source == "present":
            latest = db.execute(
                """
                SELECT * FROM attendance_sessions WHERE classroom_id = ?
                ORDER BY is_open DESC, created_at DESC, id DESC LIMIT 1
                """,
                (classroom["id"],),
            ).fetchone()
            if latest is None:
                return json_error("还没有签到记录，请先发起签到或选择“全班同学”。")
            eligible = [
                dict(row)
                for row in db.execute(
                    """
                    SELECT s.id, s.name FROM attendance_records ar
                    JOIN students s ON s.id = ar.student_id
                    WHERE ar.session_id = ? ORDER BY s.id
                    """,
                    (latest["id"],),
                ).fetchall()
            ]
            source_label = "present"
        else:
            eligible = serialize_students(db, classroom["id"])
            source_label = "all"

        if len(eligible) < 2:
            return json_error("至少需要 2 名同学才能分组。")
        group_count = max(1, math.ceil(len(eligible) / size))
        shuffled = eligible[:]
        secrets.SystemRandom().shuffle(shuffled)
        base, remainder = divmod(len(shuffled), group_count)
        now = utcnow()
        cursor = db.execute(
            "INSERT INTO group_sets (classroom_id, source, created_at) VALUES (?, ?, ?)",
            (classroom["id"], source_label, now),
        )
        set_id = cursor.lastrowid
        index = 0
        for group_index in range(group_count):
            group_size = base + (1 if group_index < remainder else 0)
            members = shuffled[index : index + group_size]
            index += group_size
            group_name = (
                GROUP_NAMES[group_index]
                if group_index < len(GROUP_NAMES)
                else f"第 {group_index + 1} 组"
            )
            group_cursor = db.execute(
                "INSERT INTO groups (set_id, name, position) VALUES (?, ?, ?)",
                (set_id, group_name, group_index + 1),
            )
            group_id = group_cursor.lastrowid
            for member in members:
                db.execute(
                    "INSERT INTO group_members (group_id, student_id) VALUES (?, ?)",
                    (group_id, member["id"]),
                )
        db.commit()
        return jsonify(
            {"success": True, "state": build_teacher_state(db, classroom)}
        )

    # ----- quizzes --------------------------------------------------------

    @app.post("/api/classrooms/<code>/quizzes")
    @teacher_api
    def create_quiz(classroom):
        data = request.get_json(silent=True) or {}
        question = clean_text(data.get("question"), 300)
        if len(question) < 2:
            return json_error("请填写题目内容。")
        raw_options = data.get("options")
        if not isinstance(raw_options, list) or len(raw_options) < 2 or len(raw_options) > 4:
            return json_error("请提供 2–4 个选项。")
        options = [clean_text(option, 120) for option in raw_options]
        if any(not option for option in options):
            return json_error("选项内容不能为空。")
        if len(set(options)) != len(options):
            return json_error("选项内容不能重复。")
        try:
            correct_index = int(data.get("correct_index"))
        except (TypeError, ValueError):
            return json_error("请选择正确答案。")
        if correct_index < 0 or correct_index >= len(options):
            return json_error("正确答案无效。")

        db = get_db()
        now = utcnow()
        db.execute(
            "UPDATE quizzes SET status = 'closed', closed_at = ? WHERE classroom_id = ? AND status = 'open'",
            (now, classroom["id"]),
        )
        db.execute(
            """
            INSERT INTO quizzes (classroom_id, question, options_json, correct_index, status, created_at)
            VALUES (?, ?, ?, ?, 'open', ?)
            """,
            (
                classroom["id"],
                question,
                json.dumps(options, ensure_ascii=False),
                correct_index,
                now,
            ),
        )
        db.commit()
        return jsonify(
            {"success": True, "state": build_teacher_state(db, classroom)}
        )

    @app.post("/api/classrooms/<code>/quizzes/<int:quiz_id>/close")
    @teacher_api
    def close_quiz(classroom, quiz_id):
        db = get_db()
        quiz = db.execute(
            "SELECT * FROM quizzes WHERE id = ? AND classroom_id = ?",
            (quiz_id, classroom["id"]),
        ).fetchone()
        if quiz is None:
            return json_error("题目不存在。", 404)
        if quiz["status"] == "open":
            db.execute(
                "UPDATE quizzes SET status = 'closed', closed_at = ? WHERE id = ?",
                (utcnow(), quiz_id),
            )
            db.commit()
        return jsonify(
            {"success": True, "state": build_teacher_state(db, classroom)}
        )

    # ----- random call ----------------------------------------------------

    @app.post("/api/classrooms/<code>/call")
    @teacher_api
    def random_call(classroom):
        data = request.get_json(silent=True) or {}
        scope = data.get("scope", "all")
        if scope not in {"all", "present"}:
            return json_error("点名范围无效。")
        fair = bool(data.get("fair", True))
        db = get_db()
        students = serialize_students(db, classroom["id"])
        if not students:
            return json_error("名单还是空的，请先导入学生。")

        if scope == "present":
            attendance = db.execute(
                """
                SELECT * FROM attendance_sessions WHERE classroom_id = ?
                ORDER BY is_open DESC, created_at DESC, id DESC LIMIT 1
                """,
                (classroom["id"],),
            ).fetchone()
            if attendance is None:
                return json_error("还没有签到记录，请选择“全班同学”。")
            present_ids = {
                row["student_id"]
                for row in db.execute(
                    "SELECT student_id FROM attendance_records WHERE session_id = ?",
                    (attendance["id"],),
                ).fetchall()
            }
            eligible = [student for student in students if student["id"] in present_ids]
            scope_label = "已签到同学"
        else:
            eligible = students
            scope_label = "全班同学"
        if not eligible:
            return json_error("当前范围内没有可点名的同学。")

        base_pool_size = len(eligible)
        if fair:
            counts = {
                row["student_id"]: row["call_count"]
                for row in db.execute(
                    "SELECT student_id, COUNT(*) AS call_count FROM calls WHERE classroom_id = ? GROUP BY student_id",
                    (classroom["id"],),
                ).fetchall()
            }
            lowest = min(counts.get(student["id"], 0) for student in eligible)
            eligible = [
                student for student in eligible if counts.get(student["id"], 0) == lowest
            ]

        chosen = secrets.choice(eligible)
        db.execute(
            "INSERT INTO calls (classroom_id, student_id, called_at) VALUES (?, ?, ?)",
            (classroom["id"], chosen["id"], utcnow()),
        )
        db.commit()
        state = build_teacher_state(db, classroom)
        return jsonify(
            {
                "success": True,
                "called": {"student_id": chosen["id"], "student_name": chosen["name"]},
                "scope": scope_label,
                "fair": fair,
                "base_pool_size": base_pool_size,
                "pool_size": len(eligible),
                "state": state,
            }
        )

    # ----- analytics export ----------------------------------------------

    @app.get("/teacher/<code>/analytics.csv")
    def analytics_csv(code):
        db = get_db()
        classroom = current_teacher_class(db, code)
        if classroom is None:
            return redirect(url_for("teacher_login_page", code=code))
        state = build_teacher_state(db, classroom)
        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow(
            [
                "姓名",
                "签到次数",
                "签到率(%)",
                "答题次数",
                "答题参与率(%)",
                "答对次数",
                "正确率(%)",
                "被点名次数",
                "综合投入度(%)",
                "状态",
            ]
        )
        status_labels = {
            "excellent": "积极",
            "steady": "平稳",
            "attention": "需关注",
        }
        for item in state["analytics"]["students"]:
            writer.writerow(
                [
                    csv_safe_cell(item["name"]),
                    item["attendance_count"],
                    item["attendance_rate"],
                    item["answered_count"],
                    item["quiz_participation"],
                    item["correct_count"],
                    item["accuracy"],
                    item["call_count"],
                    item["engagement"],
                    csv_safe_cell(status_labels[item["status"]]),
                ]
            )
        filename = quote(f"{classroom['name']}-学情报告.csv")
        response = Response(
            "\ufeff" + output.getvalue(), mimetype="text/csv; charset=utf-8"
        )
        response.headers["Content-Disposition"] = (
            f"attachment; filename=classflow-{classroom['code']}.csv; filename*=UTF-8''{filename}"
        )
        return response

    # ----- error handlers -------------------------------------------------

    @app.errorhandler(404)
    def not_found(error):
        if request.path.startswith("/api/"):
            return json_error("接口不存在。", 404)
        return render_template("404.html"), 404

    @app.errorhandler(413)
    def too_large(error):
        return json_error("请求内容过大。", 413)

    @app.errorhandler(500)
    def server_error(error):
        current_app.logger.error(
            "Unhandled application error: %s", type(error).__name__, exc_info=error
        )
        if request.path.startswith("/api/"):
            return json_error("服务器开小差了，请稍后再试。", 500)
        return render_template("500.html"), 500


app = create_app()


if __name__ == "__main__":
    app.run(
        host="0.0.0.0",
        port=int(os.environ.get("PORT", "5050")),
        debug=os.environ.get("FLASK_DEBUG") == "1",
    )
