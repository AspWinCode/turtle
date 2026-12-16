import { EditorView, keymap, lineNumbers, highlightActiveLine } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { python } from '@codemirror/lang-python';

import { Blockly, pythonGenerator, TURTLE_TOOLBOX } from './turtleBlocks';
import { runPythonTurtle, PythonRunError, resetPythonTurtle } from './skulptRunner';
import { abortPythonInput, requestPythonInput } from './pythonInput';

import { CODELAB_ORIGIN, restoreEarlierTaskDraft, taskStoragePrefix } from './taskDraft';

import './style.css';

// ?task=<id> — Codelab передаёт id элемента курса в URL iframe, чтобы разные
// задания "Черепашка" (разные уроки) не делили одно и то же сохранённое
// состояние в localStorage (без этого второе открытое задание показывало бы
// код/рисунок первого). Без параметра (прямое открытие, не из курса) —
// общий ключ, как раньше.
const taskParams = new URLSearchParams(window.location.search);
const taskId = taskParams.get('task');
// Migrate before CodeMirror or Blockly can seed the new task namespace.
restoreEarlierTaskDraft({
  storage: localStorage, taskId, rawAliases: taskParams.get('draft_aliases'),
  embedded: window.parent !== window, referrer: document.referrer,
});
const STORAGE_PREFIX = taskStoragePrefix(taskId);
const STORAGE_BLOCKS = `${STORAGE_PREFIX}blocks-xml`;
const STORAGE_CODE = `${STORAGE_PREFIX}code`;

const TARGET_ID = 'turtle-canvas';

const DEFAULT_CODE = '';

type Mode = 'blocks' | 'code';

const blocklyDiv = document.getElementById('blockly-editor') as HTMLDivElement;
const codeDiv = document.getElementById('code-editor') as HTMLDivElement;
const targetDiv = document.getElementById(TARGET_ID) as HTMLDivElement;
const outputPane = document.getElementById('python-output') as HTMLElement;
const outputEmpty = document.getElementById('python-output-empty') as HTMLParagraphElement;
const outputLog = document.getElementById('python-output-log') as HTMLPreElement;
const statusBar = document.getElementById('status-bar') as HTMLDivElement;
const runBtn = document.getElementById('run-btn') as HTMLButtonElement;
const stopBtn = document.getElementById('stop-btn') as HTMLButtonElement;
const clearBtn = document.getElementById('clear-btn') as HTMLButtonElement;
const modeBlocksBtn = document.getElementById('mode-blocks') as HTMLButtonElement;
const modeCodeBtn = document.getElementById('mode-code') as HTMLButtonElement;
const saveBtn = document.getElementById('save-btn') as HTMLButtonElement;
const openBtn = document.getElementById('open-btn') as HTMLButtonElement;
const openFileInput = document.getElementById('open-file') as HTMLInputElement;

// Новый запуск всегда открывает редактор кода. Ранее сохранённый режим
// "blocks" не должен перебивать это значение при повторном входе в задание.
let mode: Mode = 'code';
let runToken = 0; // растёт при каждом запуске/остановке — обгоняет завершение отменённого запуска

// ── Blockly ────────────────────────────────────────────────────────────────
const workspace = Blockly.inject(blocklyDiv, {
  toolbox: TURTLE_TOOLBOX,
  trashcan: true,
  zoom: { controls: true, wheel: true, startScale: 0.9 },
  grid: { spacing: 24, length: 2, colour: '#e5e5e5', snap: true },
});

const savedBlocksXml = localStorage.getItem(STORAGE_BLOCKS);
const hadSavedState = savedBlocksXml !== null || localStorage.getItem(STORAGE_CODE) !== null;
if (savedBlocksXml) {
  try {
    const dom = Blockly.utils.xml.textToDom(savedBlocksXml);
    Blockly.Xml.domToWorkspace(dom, workspace);
  } catch {
    seedDefaultBlocks();
  }
} else {
  seedDefaultBlocks();
}

function seedDefaultBlocks() {
  const block = workspace.newBlock('turtle_forward');
  const numberShadow = workspace.newBlock('math_number');
  numberShadow.setFieldValue('50', 'NUM');
  numberShadow.setShadow(true);
  numberShadow.initSvg();
  numberShadow.render();
  const input = block.getInput('DIST');
  input?.connection?.connect(numberShadow.outputConnection!);
  block.initSvg();
  block.render();
}

workspace.addChangeListener(() => {
  if (workspace.isDragging && workspace.isDragging()) return;
  const dom = Blockly.Xml.workspaceToDom(workspace);
  localStorage.setItem(STORAGE_BLOCKS, Blockly.utils.xml.domToText(dom));
});

// ── CodeMirror (Python) ─────────────────────────────────────────────────────
const savedCode = localStorage.getItem(STORAGE_CODE) ?? DEFAULT_CODE;

const codeView = new EditorView({
  state: EditorState.create({
    doc: savedCode,
    extensions: [
      lineNumbers(),
      highlightActiveLine(),
      history(),
      python(),
      keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          localStorage.setItem(STORAGE_CODE, codeView.state.doc.toString());
        }
      }),
      EditorView.theme({ '&': { height: '100%', fontSize: '14px' } }),
    ],
  }),
  parent: codeDiv,
});

// ── Режим блоки/код ──────────────────────────────────────────────────────
function setMode(next: Mode) {
  mode = next;
  const isBlocks = mode === 'blocks';
  blocklyDiv.style.display = isBlocks ? 'block' : 'none';
  codeDiv.style.display = isBlocks ? 'none' : 'block';
  outputPane.hidden = isBlocks;
  modeBlocksBtn.classList.toggle('active', isBlocks);
  modeCodeBtn.classList.toggle('active', !isBlocks);
  if (isBlocks) Blockly.svgResize(workspace);
}
setMode(mode);

modeBlocksBtn.addEventListener('click', () => setMode('blocks'));
modeCodeBtn.addEventListener('click', () => setMode('code'));

// ── Запуск ─────────────────────────────────────────────────────────────────
function setStatus(text: string, isError = false) {
  statusBar.textContent = text;
  statusBar.classList.toggle('error', isError);
}

// Batch output for programs that print repeatedly, and retain only the last
// characters so an accidental print loop cannot grow the page without limit.
const MAX_OUTPUT = 16_384;
let outputText = '';
let outputFrame: number | undefined;
let outputTruncated = false;

function renderOutput() {
  outputFrame = undefined;
  const followTail = outputLog.scrollHeight - outputLog.scrollTop - outputLog.clientHeight <= 8;
  outputLog.textContent = outputTruncated ? `[Начало вывода скрыто]\n${outputText}` : outputText;
  outputLog.hidden = outputText === '';
  outputEmpty.hidden = !outputLog.hidden;
  if (followTail) outputLog.scrollTop = outputLog.scrollHeight;
}

function appendOutput(text: string) {
  if (!text) return;
  const combined = outputText + text;
  outputTruncated ||= combined.length > MAX_OUTPUT;
  outputText = combined.slice(-MAX_OUTPUT);
  outputFrame ??= requestAnimationFrame(renderOutput);
}

function flushOutput() {
  if (outputFrame !== undefined) cancelAnimationFrame(outputFrame);
  renderOutput();
}

function resetOutput() {
  outputText = '';
  outputTruncated = false;
  flushOutput();
}

function currentCode(): string {
  if (mode === 'blocks') {
    return `import turtle\n\n${pythonGenerator.workspaceToCode(workspace)}`;
  }
  return codeView.state.doc.toString();
}

type TurtleProjectFile = {
  format: 'codelab-turtle-project';
  version: 1;
  savedAt: string;
  taskId: string | null;
  mode: Mode;
  code: string;
  blocksXml: string;
};

function projectFileName() {
  const suffix = taskId ? `-${taskId}` : '';
  return `turtle-project${suffix}-${new Date().toISOString().slice(0, 10)}.json`;
}

function saveProject() {
  const project: TurtleProjectFile = {
    format: 'codelab-turtle-project',
    version: 1,
    savedAt: new Date().toISOString(),
    taskId,
    mode,
    code: codeView.state.doc.toString(),
    blocksXml: Blockly.utils.xml.domToText(Blockly.Xml.workspaceToDom(workspace)),
  };
  const blob = new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = projectFileName();
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  setStatus('Проект сохранён в файл');
}

function isTurtleProject(value: unknown): value is TurtleProjectFile {
  if (!value || typeof value !== 'object') return false;
  const project = value as Partial<TurtleProjectFile>;
  return project.format === 'codelab-turtle-project'
    && project.version === 1
    && (project.mode === 'blocks' || project.mode === 'code')
    && typeof project.code === 'string'
    && typeof project.blocksXml === 'string';
}

async function openProject(file: File) {
  try {
    const parsed: unknown = JSON.parse(await file.text());
    if (!isTurtleProject(parsed)) throw new Error('Файл не является проектом Черепашки');

    const dom = Blockly.utils.xml.textToDom(parsed.blocksXml);
    runToken++;
    abortPythonInput();
    resetPythonTurtle(TARGET_ID);
    workspace.clear();
    Blockly.Xml.domToWorkspace(dom, workspace);
    codeView.dispatch({ changes: { from: 0, to: codeView.state.doc.length, insert: parsed.code } });
    localStorage.setItem(STORAGE_BLOCKS, parsed.blocksXml);
    localStorage.setItem(STORAGE_CODE, parsed.code);
    setMode(parsed.mode);
    setStatus('Проект открыт');
    void run();
  } catch (error) {
    setStatus(error instanceof Error ? error.message : 'Не удалось открыть проект', true);
  } finally {
    openFileInput.value = '';
  }
}

saveBtn.addEventListener('click', saveProject);
openBtn.addEventListener('click', () => openFileInput.click());
openFileInput.addEventListener('change', () => {
  const file = openFileInput.files?.[0];
  if (file) void openProject(file);
});

function containerSize(): { width: number; height: number } {
  const rect = targetDiv.getBoundingClientRect();
  // Резервные значения — на случай нулевого размера (контейнер ещё не
  // отрисован/скрыт в этот момент), чтобы Skulpt не пытался создать canvas
  // 0x0.
  return {
    width: Math.max(200, Math.floor(rect.width) || 800),
    height: Math.max(150, Math.floor(rect.height) || 600),
  };
}

// true после первого успешно завершённого запуска — используется, чтобы
// ResizeObserver ниже знал, есть ли вообще что передорисовывать при смене
// размера контейнера (не дёргать Skulpt, если ученик ещё ничего не запускал).
let hasDrawn = false;

async function run() {
  const code = currentCode();
  const myToken = ++runToken;
  runBtn.disabled = true;
  stopBtn.disabled = false;
  resetOutput();
  setStatus('Выполняется…');
  try {
    await runPythonTurtle(code, TARGET_ID, (text) => {
      if (myToken === runToken) appendOutput(text);
    }, containerSize(), requestPythonInput);
    if (myToken !== runToken) return; // отменено кнопкой "Стоп" — не перетираем её статус
    flushOutput();
    // Skulpt's turtle keyboard handlers are attached to the target container.
    // Return focus there after Run so window.listen()/onkeypress() receive keys
    // immediately instead of leaving focus on the toolbar or CodeMirror.
    targetDiv.focus();
    runBtn.disabled = false;
    stopBtn.disabled = true;
    hasDrawn = true;
    setStatus('Готово');
  } catch (e) {
    if (myToken !== runToken) return;
    flushOutput();
    runBtn.disabled = false;
    stopBtn.disabled = true;
    if (e instanceof PythonRunError) {
      setStatus(e.message, true);
    } else {
      setStatus(`Неожиданная ошибка: ${e instanceof Error ? e.message : String(e)}`, true);
    }
  }
}

function stop() {
  // Skulpt не даёт прервать уже запущенный интерпретатор напрямую — считаем
  // текущий прогон отменённым (runToken) и убираем рисунок, к которому он
  // больше не должен что-либо дорисовывать.
  runToken++;
  abortPythonInput();
  resetPythonTurtle(TARGET_ID);
  hasDrawn = false;
  runBtn.disabled = false;
  stopBtn.disabled = true;
  flushOutput();
  setStatus('Остановлено');
}

function clearCanvas() {
  runToken++;
  abortPythonInput();
  resetPythonTurtle(TARGET_ID);
  hasDrawn = false;
  resetOutput();
  runBtn.disabled = false;
  stopBtn.disabled = true;
  setStatus('Холст очищен');
}

runBtn.addEventListener('click', run);
stopBtn.addEventListener('click', stop);
clearBtn.addEventListener('click', clearCanvas);

window.addEventListener('resize', () => {
  if (mode === 'blocks') Blockly.svgResize(workspace);
});

// Skulpt создаёт canvas ровно под размер контейнера НА МОМЕНТ запуска
// (см. containerSize()/runPythonTurtle) и потом сам его не меняет — если
// контейнер после этого станет больше (ученик перетащил разделитель панелей
// в Codelab шире, развернул окно, или первый автозапуск ниже случился до
// того, как раскладка страницы-хозяина устоялась), рисунок так и остаётся
// маленьким посреди большого пустого холста ("у некоторых ограничен экран
// вывода"). Передорисовываем при заметной смене размера контейнера — тем же
// run(), которым и так перерисовывается код при каждом запуске.
let resizeRedrawTimer: number | undefined;
let lastObservedSize = { width: 0, height: 0 };
const canvasResizeObserver = new ResizeObserver((entries) => {
  const entry = entries[0];
  if (!entry) return;
  const { width, height } = entry.contentRect;
  // Игнорируем субпиксельный шум/первое срабатывание сразу после запуска —
  // интересует только заметная смена доступного места (развернули панель,
  // окно и т.п.), не каждое дрожание layout.
  const changed = Math.abs(width - lastObservedSize.width) > 20 || Math.abs(height - lastObservedSize.height) > 20;
  lastObservedSize = { width, height };
  if (!changed || !hasDrawn || stopBtn.disabled === false) return; // stopBtn enabled ⇒ уже что-то выполняется
  window.clearTimeout(resizeRedrawTimer);
  resizeRedrawTimer = window.setTimeout(() => {
    if (hasDrawn) void run();
  }, 300);
});
canvasResizeObserver.observe(document.getElementById('canvas-pane') as HTMLElement);

// Прогресс (код/блоки) и так лежит в localStorage и переживает перезагрузку
// страницы — но раньше сам РИСУНОК не восстанавливался: ученик возвращался
// на задание (например, после перехода на другой пункт курса и обратно — а
// iframe при этом монтируется заново, см. StepIframeTaskView в Codelab) и
// видел пустой холст, пока не нажимал "Запустить" ещё раз. Выглядело как
// "прогресс слетел", хотя код был цел. Автозапуск последнего сохранённого
// состояния сразу при открытии чинит именно это — но только если состояние
// действительно было сохранено (не дёргаем Skulpt на пустом месте у
// первого открывшего задание ученика).
if (hadSavedState) {
  run();
}

// ── Сдача проекта тренеру ────────────────────────────────────────────────
// Кнопка видна только когда страница встроена в Codelab как проект с
// ручной проверкой (?task=<id>&project=1, см. CoursePage.tsx::TurtleProjectView
// в Codelab) — без этого параметра (обычное задание "Черепашка" без
// проверки, или открытие редактора напрямую не из Codelab) кнопки нет,
// потому что отправлять код в таком случае некуда и некому.
const isProjectEmbed = new URLSearchParams(window.location.search).get('project') === '1';
const submitGroup = document.getElementById('submit-group') as HTMLDivElement;
const submitBtn = document.getElementById('submit-btn') as HTMLButtonElement;
const submitStatus = document.getElementById('submit-status') as HTMLSpanElement;

if (isProjectEmbed && window.parent !== window) {
  submitGroup.hidden = false;

  function setSubmitStatus(text: string, kind: 'ok' | 'error' | '' = '') {
    submitStatus.textContent = text;
    submitStatus.classList.toggle('error', kind === 'error');
    submitStatus.classList.toggle('ok', kind === 'ok');
  }

  // Ответ родителя после фактической загрузки/отправки на бэкенд Codelab —
  // поэтому "Отправлено" показываем только по этому сообщению, не сразу по
  // клику (иначе ученик решит, что всё сдано, даже если родитель ответил
  // ошибкой сети/валидации).
  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || event.origin !== CODELAB_ORIGIN) return;
    const data = event.data as { type?: string; taskId?: string | number; ok?: boolean; message?: string } | null;
    if (!data || data.type !== 'codelab-turtle-submit-result') return;
    if (String(data.taskId) !== String(taskId)) return;
    submitBtn.disabled = false;
    setSubmitStatus(data.message || (data.ok ? 'Отправлено' : 'Ошибка отправки'), data.ok ? 'ok' : 'error');
  });

  submitBtn.addEventListener('click', () => {
    const code = currentCode();
    if (!code.trim()) {
      setSubmitStatus('Нечего сдавать — сначала напишите код', 'error');
      return;
    }
    submitBtn.disabled = true;
    setSubmitStatus('Отправляем…');
    window.parent.postMessage({ type: 'codelab-turtle-submit', taskId, code }, CODELAB_ORIGIN);
  });
}
