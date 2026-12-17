"""開發用：python tools/dev_server.py [連接埠]（資料放 data/devdata，MariaDB 用 packaging/mariadb）"""
import os
import runpy
import sys

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
os.environ.setdefault("CS_DATA_DIR", os.path.join(HERE, "data", "devdata"))
os.environ.setdefault("CS_MARIADB_BIN", os.path.join(HERE, "packaging", "mariadb", "bin"))
os.environ.setdefault("CS_KEY", "dev")
sys.path.insert(0, HERE)
os.chdir(HERE)
sys.argv = [os.path.join(HERE, "main.py"), "--web", sys.argv[1] if len(sys.argv) > 1 else "8990"]
runpy.run_path(os.path.join(HERE, "main.py"), run_name="__main__")
