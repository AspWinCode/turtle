"""Cross-origin browser regression. Serve the built assets through Playwright
routes on the real origins without contacting either site."""
import mimetypes
import os
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit

from playwright.sync_api import expect, sync_playwright

DIST = (Path(__file__).resolve().parents[1] / "dist").resolve()
C = "https://codelab.tirskix.space"
T = "https://turtle.tirskix.space"
OTHER = "https://other.invalid"
DRAFT = 'print("несданная работа ученика")'


def route_fixture(route):
    url = urlsplit(route.request.url)
    origin = f"{url.scheme}://{url.netloc}"
    if origin in {C, OTHER}:
        query = urlencode({key: vals[0] for key, vals in parse_qs(url.query).items()})
        parent = (
            '<meta charset=utf-8><script>window.received=[]; window.addEventListener("message", e=>{'
            'if(e.data?.type!=="codelab-turtle-submit")return;window.received.push(e.data);'
            'e.source.postMessage({type:"codelab-turtle-submit-result",taskId:e.data.taskId,ok:true,'
            'message:"Сдано в тесте"},e.origin);});</script>'
            f'<iframe title="Урок" width="1000" height="500" src="{T}/?{query}"></iframe>'
        )
        route.fulfill(content_type="text/html; charset=utf-8", body=parent)
    elif origin == T:
        path = (DIST / url.path.lstrip("/")).resolve() if url.path != "/" else DIST / "index.html"
        if path.is_relative_to(DIST) and path.is_file():
            route.fulfill(status=200, path=str(path), content_type=mimetypes.guess_type(path)[0])
        else:
            route.fulfill(status=404, body="")
    else:
        route.abort()


with sync_playwright() as runtime:
    browser = runtime.chromium.launch(executable_path=os.environ.get("CHROMIUM"), args=["--no-proxy-server"])
    context = browser.new_context(service_workers="block")
    context.route("**/*", route_fixture)
    page = context.new_page()
    frame = page.frame_locator('iframe[title="Урок"]')
    editor = frame.locator(".cm-content")

    def visit(task, ancestors="", host=C):
        page.goto(host + "/lesson?" + urlencode({"task": task, "blank": "1", "draft_aliases": ancestors}))

    visit(101)
    editor.fill(DRAFT)
    visit(102, "301,101")
    expect(editor).to_have_text(DRAFT)
    new_text = 'print("доработал")'
    editor.fill(new_text)
    visit(103, "102,101")
    expect(editor).to_have_text(new_text)
    visit(101)
    expect(editor).to_have_text(DRAFT)

    visit(104)
    editor.fill("x = 1")
    editor.fill("")
    visit(104, "101")
    expect(editor).to_have_text("")

    visit(105, "101", OTHER)
    expect(editor).to_have_text("")
    visit(106, "101,101")
    expect(editor).to_have_text("")
    visit(107, ",".join(["101"] + list(map(str, range(1, 17)))))
    expect(editor).to_have_text("")
    page.goto(T + "/?task=108&blank=1&draft_aliases=101")
    expect(page.locator(".cm-content")).to_have_text("")

    # Migrate actual Blockly state along with Python. Use one ancestor snapshot
    # rather than taking Python from one and blocks from another.
    visit(110)
    editor.fill("x = 97")
    blocks = ('<xml xmlns="https://developers.google.com/blockly/xml">'
              '<block type="turtle_forward" x="33" y="33"><value name="DIST">'
              '<shadow type="math_number"><field name="NUM">97</field></shadow>'
              '</value></block></xml>')
    editor.evaluate("(el, xml) => localStorage.setItem('turtle:task:110:blocks-xml', xml)", blocks)
    visit(111, "110,101")
    expect(editor).to_have_text("x = 97")
    copied = editor.evaluate("() => localStorage.getItem('turtle:task:111:blocks-xml')")
    assert '97</field>' in copied
    kept = editor.evaluate("() => localStorage.getItem('turtle:task:110:blocks-xml')")
    assert kept == blocks

    expect(frame.locator("#submit-group")).to_be_hidden()
    page.goto(C + "/lesson?task=112&project=1&blank=1&draft_aliases=101")
    expect(editor).to_have_text(DRAFT)
    frame.get_by_role("button", name="📤 Сдать проект").click()
    expect(frame.locator("#submit-status")).to_have_text("Сдано в тесте")
    sent = page.evaluate("window.received")
    assert len(sent) == 1 and sent[0]["taskId"] == "112" and sent[0]["code"] == DRAFT

    page.goto(OTHER + "/lesson?task=113&project=1&blank=1")
    editor.fill("x = 113")
    frame.get_by_role("button", name="📤 Сдать проект").click()
    page.evaluate("""() => document.querySelector("iframe").contentWindow.postMessage({
      type:"codelab-turtle-submit-result",taskId:"113",ok:true,message:"Ложный ответ"
    }, "https://turtle.tirskix.space")""")
    expect(frame.locator("#submit-status")).to_have_text("Отправляем…")
    assert page.evaluate("window.received") == []
    browser.close()

print("Turtle across-publish local draft browser regression passed")
