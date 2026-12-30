PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS classrooms (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    code          TEXT NOT NULL UNIQUE,
    name          TEXT NOT NULL,
    teacher_name  TEXT NOT NULL,
    pin_hash      TEXT NOT NULL,
    created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS students (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    classroom_id   INTEGER NOT NULL REFERENCES classrooms(id) ON DELETE CASCADE,
    name           TEXT NOT NULL,
    token          TEXT NOT NULL UNIQUE,
    joined_at      TEXT NOT NULL,
    UNIQUE (classroom_id, name)
);

CREATE TABLE IF NOT EXISTS attendance_sessions (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    classroom_id   INTEGER NOT NULL REFERENCES classrooms(id) ON DELETE CASCADE,
    title          TEXT NOT NULL,
    code           TEXT NOT NULL,
    is_open        INTEGER NOT NULL DEFAULT 1,
    created_at     TEXT NOT NULL,
    closed_at      TEXT
);

CREATE TABLE IF NOT EXISTS attendance_records (
    session_id      INTEGER NOT NULL REFERENCES attendance_sessions(id) ON DELETE CASCADE,
    student_id      INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    checked_in_at   TEXT NOT NULL,
    PRIMARY KEY (session_id, student_id)
);

CREATE TABLE IF NOT EXISTS group_sets (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    classroom_id   INTEGER NOT NULL REFERENCES classrooms(id) ON DELETE CASCADE,
    source         TEXT NOT NULL DEFAULT 'all',
    created_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS groups (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    set_id         INTEGER NOT NULL REFERENCES group_sets(id) ON DELETE CASCADE,
    name           TEXT NOT NULL,
    position       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS group_members (
    group_id       INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    student_id     INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    PRIMARY KEY (group_id, student_id)
);

CREATE TABLE IF NOT EXISTS quizzes (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    classroom_id   INTEGER NOT NULL REFERENCES classrooms(id) ON DELETE CASCADE,
    question       TEXT NOT NULL,
    options_json   TEXT NOT NULL,
    correct_index  INTEGER NOT NULL,
    status         TEXT NOT NULL DEFAULT 'open',
    created_at     TEXT NOT NULL,
    closed_at      TEXT
);

CREATE TABLE IF NOT EXISTS answers (
    quiz_id        INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
    student_id     INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    choice_index   INTEGER NOT NULL,
    answered_at    TEXT NOT NULL,
    PRIMARY KEY (quiz_id, student_id)
);

CREATE TABLE IF NOT EXISTS calls (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    classroom_id   INTEGER NOT NULL REFERENCES classrooms(id) ON DELETE CASCADE,
    student_id     INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    called_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS login_attempts (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    client_ip       TEXT NOT NULL,
    classroom_code  TEXT NOT NULL,
    failed_at       TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_students_classroom ON students (classroom_id);
CREATE INDEX IF NOT EXISTS idx_attendance_classroom ON attendance_sessions (classroom_id, created_at);
CREATE INDEX IF NOT EXISTS idx_groupset_classroom ON group_sets (classroom_id, created_at);
CREATE INDEX IF NOT EXISTS idx_quiz_classroom ON quizzes (classroom_id, created_at);
CREATE INDEX IF NOT EXISTS idx_answers_quiz ON answers (quiz_id);
CREATE INDEX IF NOT EXISTS idx_calls_classroom ON calls (classroom_id, called_at);
CREATE INDEX IF NOT EXISTS idx_calls_student ON calls (student_id);
CREATE INDEX IF NOT EXISTS idx_login_attempts_lookup ON login_attempts (client_ip, classroom_code, failed_at);
