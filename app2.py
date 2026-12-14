import sys
import os
import threading
import webbrowser
from flask import Flask, request, jsonify, render_template
import random

if getattr(sys, 'frozen', False):
    template_folder = os.path.join(sys._MEIPASS, 'templates')
    app = Flask(__name__, template_folder=template_folder)
else:
    app = Flask(__name__)

@app.route('/')
def index():
    return render_template('index.html')

@app.route('/api/draw', methods=['POST'])
def draw():
    return jsonify({"list": [1, 2, 3], "success": True})

def open_browser():
    webbrowser.open_new('http://127.0.0.1:5000/')

if __name__ == '__main__':
    threading.Timer(1.5, open_browser).start()
    app.run(host='127.0.0.1', port=5000)
