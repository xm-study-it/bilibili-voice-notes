"""用法：python run.py 轮数 [场景名...]；结果追加到 results.jsonl"""
import asyncio, json, os, sys, time, traceback
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scenarios as S
from harness import async_playwright

async def main():
    n = int(sys.argv[1]); names = sys.argv[2:]
    if n < 1:
        sys.exit("轮数至少为 1")
    unknown = set(names) - {f.__name__ for f in S.ALL} - {"s_three_minutes"}
    if unknown:
        sys.exit("未知场景 " + ", ".join(sorted(unknown)))
    failed = False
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
                failed |= not ok
                rec = {"s": f.__name__, "i": i, "ok": ok, "info": info, "sec": round(time.time() - t0, 1), "run": sys.argv[0]}
                print(("✅" if ok else "❌"), f.__name__, i, f"{rec['sec']}s", info, flush=True)
                out.write(json.dumps(rec, ensure_ascii=False) + "\n"); out.flush()
    out.close()
    return int(failed)

sys.exit(asyncio.run(main()))
