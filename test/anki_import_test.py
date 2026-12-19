"""用真 Anki 内核（pip install anki）导入插件导出的 Anki 文件：牌组、标签、正反面、再导入不重复。
用法：python3 test/anki_import_test.py（没装 anki 就跳过）"""
import json, os, subprocess, sys, tempfile
try:
    from anki.collection import Collection
    from anki.import_export_pb2 import ImportCsvRequest
except ImportError:
    print("跳过：没装 anki（pip install anki）"); sys.exit(0)
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
JS = r'''
const X=require(process.argv[1]); const fs=require("fs");
const a=(id,s,c)=>({id,start:s,end:s+3,course:{id:"BVc",title:"计算机网络"},video:{key:"BVc_p1",url:"https://www.bilibili.com/video/BVc?p=1",p:1,title:"P1"},voice:{transcript:"口述"+id},frame:"data:image/jpeg;base64,/9j/2Q==",status:"done",card:c});
const all={"ann:BVc_p1":[a("x1",10,{title:"握手",question:"为什么三次？",answer:"防止旧连接\n误建立",key_points:["SYN"],check:"两次行吗",check_answer:"不行"}),a("x2",50,{title:"窗口",answer:"流量控制"})]};
fs.writeFileSync(process.argv[2]+"/a.txt",X.ankiText(all).text);
all["ann:BVc_p1"][0].card.answer="改过的答案";
fs.writeFileSync(process.argv[2]+"/b.txt",X.ankiText(all).text);
'''
d = tempfile.mkdtemp()
subprocess.run(["node", "-e", JS, os.path.join(ROOT, "extension/export.js"), d], check=True)
col = Collection(os.path.join(d, "c.anki2"))
def imp(p):
    return col.import_csv(ImportCsvRequest(path=p, metadata=col.get_csv_metadata(path=p, delimiter=None)))
r = imp(os.path.join(d, "a.txt"))
notes = {col.get_note(n).guid: col.get_note(n) for n in col.find_notes("")}
fail = 0
def ok(c, m):
    global fail
    print(("✅ " if c else "❌ ") + m); fail += not c
ok(len(r.log.new) == 3 and set(notes) == {"va-x1", "va-x1-check", "va-x2"}, f"导入 3 张：{sorted(notes)}")
x1 = notes["va-x1"]
ok("为什么三次" in x1.fields[0] and "防止旧连接" not in x1.fields[0], "正面是问题")
ok("防止旧连接<br>误建立" in x1.fields[1], "背面是答案，换行保留")
ok(col.decks.name(col.get_card(x1.card_ids()[0]).did) == "口述标注::计算机网络", "牌组按课程")
ok("口述标注" in x1.tags, f"标签：{x1.tags}")
ok("<img src=\"data:image/jpeg" in notes["va-x2"].fields[1], "截图在背面")
r2 = imp(os.path.join(d, "b.txt"))
ok(len(r2.log.new) == 0 and len(r2.log.updated) == 1 and col.note_count() == 3, f"再导入：新增 {len(r2.log.new)}、更新 {len(r2.log.updated)}、共 {col.note_count()}")
ok("改过的答案" in col.get_note(x1.id).fields[1], "更新的是同一张卡")
col.close()
print("\n全部通过" if not fail else f"\n{fail} 项失败"); sys.exit(1 if fail else 0)
