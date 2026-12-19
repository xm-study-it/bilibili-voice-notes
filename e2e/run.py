"""用法：python run.py 轮数 [场景名...]；结果追加到 results.jsonl"""
import asyncio, json, os, sys, time, traceback
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scenarios as S
from harness import async_playwright

async def main():
    n = int(sys.argv[1]); names = sys.argv[2:]
    todo = [f for f in S.ALL if not names or f.__name__ in names]
    if "s_three_minutes" in names: todo.append(S.s_three_minutes)
    out = open(os.environ.get("OUT", "results.jsonl"), "a")
    async with async_playwright() as p:
        for f in todo:
            for i in range(n):
                t0 = time.time()
                try:
                    info = await asyncio.wait_for(f(p), 260); ok = True
                except S.Fail as e:
                    ok, info = False, str(e)
                except Exception as e:
                    ok, info = False, "异常：" + "".join(traceback.format_exception_only(e)).strip()[:300]
                # 关掉残留的浏览器
                for b in list(getattr(p.chromium, "_contexts", []) or []):
                    pass
                rec = {"s": f.__name__, "i": i, "ok": ok, "info": info, "sec": round(time.time() - t0, 1), "run": sys.argv[0]}
                print(("✅" if ok else "❌"), f.__name__, i, f"{rec['sec']}s", info, flush=True)
                out.write(json.dumps(rec, ensure_ascii=False) + "\n"); out.flush()
asyncio.run(main())
