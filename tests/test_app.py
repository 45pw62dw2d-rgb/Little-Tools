import pytest

from app import DEMO_CODE, create_app


@pytest.fixture()
def app(tmp_path):
    return create_app(
        {
            "TESTING": True,
            "DATABASE": str(tmp_path / "test.sqlite"),
            "SEED_DEMO": False,
            "SECRET_KEY": "test-secret",
        }
    )


@pytest.fixture()
def teacher(app):
    return app.test_client()


def create_class(client, students="林知夏\n周予安\n沈星澄", name="高一（3）班 · 信息技术"):
    response = client.post(
        "/api/classrooms",
        json={
            "name": name,
            "teacher_name": "陈老师",
            "pin": "2468",
            "students": students,
        },
    )
    assert response.status_code == 201, response.get_json()
    payload = response.get_json()
    return payload["code"]


def join_student(app, code, name):
    client = app.test_client()
    response = client.post(f"/api/classrooms/{code}/join", json={"name": name})
    assert response.status_code == 200, response.get_json()
    return client


def start_attendance(client, code, title="今天 · 课堂签到"):
    response = client.post(
        f"/api/classrooms/{code}/attendance/start", json={"title": title}
    )
    assert response.status_code == 200, response.get_json()
    return response.get_json()["state"]


def test_pages_load(app):
    client = app.test_client()
    landing = client.get("/")
    assert landing.status_code == 200
    assert "让课堂互动" in landing.get_data(as_text=True)
    for label in ["签到", "随机点名", "智能分组", "随堂测", "学情分析"]:
        assert label in landing.get_data(as_text=True)
    assert client.get("/join").status_code == 200
    assert client.get("/teacher/login").status_code == 200
    assert client.get("/teacher").status_code == 302
    assert client.get("/api/health").get_json()["ok"] is True


def test_teacher_auth_and_student_join(teacher, app):
    code = create_class(teacher, "林知夏\n周予安\n沈星澄")
    assert len(code) == 6

    assert app.test_client().get(f"/api/classrooms/{code}/teacher-state").status_code == 401
    assert teacher.post(
        "/api/teacher/login", json={"code": code, "pin": "0000"}
    ).status_code == 401

    other_teacher = app.test_client()
    login = other_teacher.post(
        "/api/teacher/login", json={"code": code.lower(), "pin": "2468"}
    )
    assert login.status_code == 200
    state = other_teacher.get(f"/api/classrooms/{code}/teacher-state").get_json()
    assert state["classroom"]["code"] == code
    assert state["students"][0]["name"] == "林知夏"
    assert "token" not in state["students"][0]

    student = join_student(app, code, "林知夏")
    student_state = student.get(f"/api/classrooms/{code}/student-state").get_json()
    assert student_state["student"]["name"] == "林知夏"
    assert student_state["student"]["id"] == state["students"][0]["id"]
    assert student_state["students_count"] == 3

    newcomer = join_student(app, code, "新同学")
    assert newcomer.get(f"/api/classrooms/{code}/student-state").get_json()["student"]["name"] == "新同学"
    assert teacher.get(f"/api/classrooms/{code}/teacher-state").get_json()["analytics"]["student_count"] == 4

    unauth_student = app.test_client().get(f"/api/classrooms/{code}/student-state")
    assert unauth_student.status_code == 401


def test_attendance_lifecycle(teacher, app):
    code = create_class(teacher, "林知夏\n周予安\n沈星澄")
    student = join_student(app, code, "林知夏")

    state = start_attendance(teacher, code)
    session_id = state["attendance_sessions"][0]["id"]
    assert state["attendance_sessions"][0]["is_open"] is True
    assert len(state["attendance_sessions"][0]["code"]) == 4

    before = student.get(f"/api/classrooms/{code}/student-state").get_json()
    assert before["attendance"]["is_open"] is True
    assert before["attendance"]["checked_in"] is False

    checkin = student.post(
        f"/api/classrooms/{code}/attendance/checkin", json={"session_id": session_id}
    )
    assert checkin.status_code == 200
    assert checkin.get_json()["attendance"]["checked_in"] is True
    # Idempotent: a repeated check-in does not create a second record.
    assert student.post(
        f"/api/classrooms/{code}/attendance/checkin", json={"session_id": session_id}
    ).status_code == 200

    state = teacher.get(f"/api/classrooms/{code}/teacher-state").get_json()
    assert state["attendance_sessions"][0]["present_count"] == 1
    assert state["analytics"]["latest_attendance"]["rate"] == pytest.approx(33.3, abs=0.1)

    # Teacher can manually mark a student present and undo it.
    second_id = state["students"][1]["id"]
    manual = teacher.post(
        f"/api/classrooms/{code}/attendance/{session_id}/students/{second_id}",
        json={"present": True},
    )
    assert manual.get_json()["state"]["attendance_sessions"][0]["present_count"] == 2
    manual = teacher.post(
        f"/api/classrooms/{code}/attendance/{session_id}/students/{second_id}",
        json={"present": False},
    )
    assert manual.get_json()["state"]["attendance_sessions"][0]["present_count"] == 1

    closed = teacher.post(f"/api/classrooms/{code}/attendance/{session_id}/close")
    assert closed.get_json()["state"]["attendance_sessions"][0]["is_open"] is False
    late = join_student(app, code, "周予安").post(
        f"/api/classrooms/{code}/attendance/checkin", json={"session_id": session_id}
    )
    assert late.status_code == 409

    next_state = start_attendance(teacher, code, "新的一场签到")
    assert next_state["attendance_sessions"][0]["is_open"] is True
    assert next_state["attendance_sessions"][1]["is_open"] is False


def test_fair_random_call_and_scope(teacher, app):
    code = create_class(teacher, "甲同学\n乙同学\n丙同学")
    names = []
    for _ in range(3):
        response = teacher.post(
            f"/api/classrooms/{code}/call", json={"scope": "all", "fair": True}
        )
        assert response.status_code == 200, response.get_json()
        payload = response.get_json()
        names.append(payload["called"]["student_name"])
        assert payload["fair"] is True
    assert set(names) == {"甲同学", "乙同学", "丙同学"}

    state = start_attendance(teacher, code)
    session_id = state["attendance_sessions"][0]["id"]
    first_id = state["students"][0]["id"]
    teacher.post(
        f"/api/classrooms/{code}/attendance/{session_id}/students/{first_id}",
        json={"present": True},
    )
    present_call = teacher.post(
        f"/api/classrooms/{code}/call", json={"scope": "present", "fair": True}
    )
    assert present_call.status_code == 200
    assert present_call.get_json()["called"]["student_name"] == "甲同学"
    assert present_call.get_json()["scope"] == "已签到同学"
    assert present_call.get_json()["base_pool_size"] == 1

    history = teacher.get(f"/api/classrooms/{code}/teacher-state").get_json()["calls"]
    assert len(history) == 4
    assert history[0]["student_name"] == "甲同学"


def test_groups_are_balanced_and_cover_everyone(teacher, app):
    names = ["甲同学", "乙同学", "丙同学", "丁同学", "戊同学"]
    code = create_class(teacher, "\n".join(names))
    response = teacher.post(f"/api/classrooms/{code}/groups", json={"size": 2, "source": "all"})
    assert response.status_code == 200, response.get_json()
    group_set = response.get_json()["state"]["group_set"]
    sizes = sorted(len(group["members"]) for group in group_set["groups"])
    assert sizes == [1, 2, 2]
    grouped_names = [member["name"] for group in group_set["groups"] for member in group["members"]]
    assert sorted(grouped_names) == sorted(names)
    assert len(grouped_names) == len(set(grouped_names))

    # Present-only grouping uses the latest attendance record.
    state = start_attendance(teacher, code)
    session_id = state["attendance_sessions"][0]["id"]
    present_ids = [state["students"][0]["id"], state["students"][1]["id"]]
    for student_id in present_ids:
        teacher.post(
            f"/api/classrooms/{code}/attendance/{session_id}/students/{student_id}",
            json={"present": True},
        )
    present_groups = teacher.post(
        f"/api/classrooms/{code}/groups", json={"size": 2, "source": "present"}
    )
    assert present_groups.status_code == 200
    payload = present_groups.get_json()["state"]["group_set"]
    assert payload["source"] == "present"
    assert sum(len(group["members"]) for group in payload["groups"]) == 2

    assert teacher.post(
        f"/api/classrooms/{code}/groups", json={"size": 99, "source": "all"}
    ).status_code == 400


def test_quiz_flow_does_not_leak_answer_while_open(teacher, app):
    code = create_class(teacher, "林知夏\n周予安\n沈星澄")
    student = join_student(app, code, "林知夏")

    payload = {
        "question": "IPv4 地址的长度是多少位？",
        "options": ["16 位", "32 位", "64 位", "128 位"],
        "correct_index": 1,
    }
    response = teacher.post(f"/api/classrooms/{code}/quizzes", json=payload)
    assert response.status_code == 200, response.get_json()
    state = response.get_json()["state"]
    quiz = state["quizzes"][0]
    assert quiz["status"] == "open"

    active = student.get(f"/api/classrooms/{code}/student-state").get_json()["quiz"]
    assert active["id"] == quiz["id"]
    assert "correct_index" not in active
    assert active["answered"] is False

    submit = student.post(
        f"/api/classrooms/{code}/quizzes/{quiz['id']}/answer", json={"choice_index": 1}
    )
    assert submit.status_code == 200
    assert submit.get_json()["quiz"]["answered"] is True
    assert "correct_index" not in submit.get_json()["quiz"]
    duplicate = student.post(
        f"/api/classrooms/{code}/quizzes/{quiz['id']}/answer", json={"choice_index": 0}
    )
    assert duplicate.status_code == 409

    state = teacher.get(f"/api/classrooms/{code}/teacher-state").get_json()
    assert state["quizzes"][0]["stats"]["answered"] == 1
    assert state["quizzes"][0]["stats"]["accuracy"] == 100.0
    assert state["analytics"]["quiz_participation"] == pytest.approx(33.3, abs=0.1)

    closed = teacher.post(f"/api/classrooms/{code}/quizzes/{quiz['id']}/close")
    assert closed.status_code == 200
    reviewed = student.get(f"/api/classrooms/{code}/student-state").get_json()["quiz"]
    assert reviewed["status"] == "closed"
    assert reviewed["correct_index"] == 1
    assert reviewed["is_correct"] is True

    # Publishing a new question automatically closes the previous open one.
    second = teacher.post(
        f"/api/classrooms/{code}/quizzes",
        json={
            "question": "下面哪个是列表？",
            "options": ["[1, 2]", "(1, 2)"],
            "correct_index": 0,
        },
    )
    assert second.status_code == 200
    quizzes = second.get_json()["state"]["quizzes"]
    assert [item["status"] for item in quizzes] == ["open", "closed"]


def test_analytics_and_csv_export(teacher, app):
    code = create_class(teacher, "林知夏\n周予安")
    student = join_student(app, code, "林知夏")
    state = start_attendance(teacher, code)
    session_id = state["attendance_sessions"][0]["id"]
    student.post(
        f"/api/classrooms/{code}/attendance/checkin", json={"session_id": session_id}
    )

    quiz_state = teacher.post(
        f"/api/classrooms/{code}/quizzes",
        json={"question": "1 + 1 = ?", "options": ["1", "2", "3"], "correct_index": 1},
    ).get_json()["state"]
    quiz_id = quiz_state["quizzes"][0]["id"]
    student.post(
        f"/api/classrooms/{code}/quizzes/{quiz_id}/answer", json={"choice_index": 1}
    )
    teacher.post(f"/api/classrooms/{code}/call", json={"scope": "all", "fair": True})

    analytics = teacher.get(f"/api/classrooms/{code}/teacher-state").get_json()["analytics"]
    by_name = {item["name"]: item for item in analytics["students"]}
    assert by_name["林知夏"]["attendance_rate"] == 100.0
    assert by_name["林知夏"]["accuracy"] == 100.0
    assert by_name["林知夏"]["engagement"] == 100.0
    assert by_name["林知夏"]["status"] == "excellent"
    assert by_name["周予安"]["engagement"] == 0.0
    assert by_name["周予安"]["status"] == "attention"
    assert analytics["attendance_rate"] == 50.0
    assert analytics["quiz_participation"] == 50.0
    assert analytics["quiz_accuracy"] == 100.0
    assert analytics["attention_count"] == 1
    assert analytics["top_students"][0]["name"] == "林知夏"

    export = teacher.get(f"/teacher/{code}/analytics.csv")
    assert export.status_code == 200
    assert export.mimetype == "text/csv"
    text = export.get_data(as_text=True)
    assert "姓名" in text and "林知夏" in text and "综合投入度" in text
    assert app.test_client().get(f"/teacher/{code}/analytics.csv").status_code == 302


def test_validation_and_roster_import(teacher, app):
    invalid = teacher.post(
        "/api/classrooms", json={"name": "测试课堂", "teacher_name": "陈老师", "pin": "abc"}
    )
    assert invalid.status_code == 400

    code = create_class(teacher, "林知夏")
    response = teacher.post(
        f"/api/classrooms/{code}/students", json={"students": "林知夏\n周予安，沈星澄\n\n周予安"}
    )
    assert response.status_code == 200, response.get_json()
    payload = response.get_json()
    assert payload["added"] == 2
    assert payload["skipped"] == ["林知夏"]
    names = [student["name"] for student in payload["state"]["students"]]
    assert names == ["林知夏", "周予安", "沈星澄"]

    assert teacher.post(
        f"/api/classrooms/{code}/quizzes",
        json={"question": "?", "options": ["A", "A"], "correct_index": 0},
    ).status_code == 400
    assert app.test_client().post(
        "/api/classrooms/UNKNOWN/join", json={"name": "同学"}
    ).status_code == 404


def test_teacher_cannot_access_another_classroom(app):
    teacher_a = app.test_client()
    teacher_b = app.test_client()
    code_a = create_class(teacher_a, "甲同学\n乙同学")
    code_b = create_class(teacher_b, "丙同学\n丁同学")
    assert teacher_a.get(f"/api/classrooms/{code_b}/teacher-state").status_code == 401
    assert teacher_b.get(f"/api/classrooms/{code_a}/teacher-state").status_code == 401


def test_demo_classroom_is_seeded_and_resettable(tmp_path):
    demo_app = create_app(
        {
            "TESTING": True,
            "DATABASE": str(tmp_path / "demo.sqlite"),
            "SEED_DEMO": True,
            "SECRET_KEY": "demo-test",
        }
    )
    client = demo_app.test_client()
    assert client.get("/demo").status_code == 302
    state = client.get(f"/api/classrooms/{DEMO_CODE}/teacher-state").get_json()
    assert state["classroom"]["is_demo"] is True
    assert len(state["students"]) == 36
    assert len(state["attendance_sessions"]) == 4
    assert len(state["quizzes"]) == 4
    assert state["group_set"]["groups"]
    assert state["analytics"]["attendance_rate"] > 80
    assert state["analytics"]["quiz_accuracy"] > 60

    before = state["quizzes"][0]["stats"]["answered"]
    reset = client.post("/api/demo/reset")
    assert reset.status_code == 200
    after_state = client.get(f"/api/classrooms/{DEMO_CODE}/teacher-state").get_json()
    assert after_state["quizzes"][0]["stats"]["answered"] == before
    assert len(after_state["students"]) == 36
