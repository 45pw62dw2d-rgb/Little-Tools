from flask import Flask, request, jsonify, render_template
import random
import time

app = Flask(__name__)


@app.route('/')
def index():
    return render_template('index.html')


@app.route('/api/draw', methods=['POST'])
def draw():
    data = request.json
    try:
        count = int(data.get('count'))
        stu_count = int(data.get('stu_count'))

        if count <= 0:
            return jsonify({"error": "?你是在玩弄本系统的感情吗? (￣ε(#￣)"})
        if stu_count <= 0:
            return jsonify({"error": f"?你是认真的?班级{stu_count}个人? (￣_￣|||)"})
        if stu_count < count:
            return jsonify({"error": "抽的人比班里人还多？你是想召唤影分身吗？ (￣_￣|||)"})

        random_list = random.sample(range(1, stu_count + 1), count)
        return jsonify({"success": True, "list": random_list})

    except ValueError:
        return jsonify({"error": "你好粗心哦，居然输错了，只能输入纯数字！(￣_￣|||)"})


if __name__ == '__main__':
    app.run(host='0.0.0.0', port=5000)