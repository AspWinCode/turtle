/** Dialogs attached to this document also work in cross-origin lesson iframes,
 * where browser-native prompt() may be unavailable. */
export type PythonInputRequest = { title: string; message: string } & (
  | { kind: 'text' }
  | { kind: 'number'; initial: number | null; min: number | null; max: number | null }
);

export type RequestPythonInput = (request: PythonInputRequest) => Promise<string | number | null>;

const dialog = document.getElementById('python-input-dialog') as HTMLDialogElement;
const form = document.getElementById('python-input-form') as HTMLFormElement;
const title = document.getElementById('python-input-title') as HTMLHeadingElement;
const label = document.getElementById('python-input-label') as HTMLLabelElement;
const field = document.getElementById('python-input-value') as HTMLInputElement;
const error = document.getElementById('python-input-error') as HTMLParagraphElement;
const cancelButton = document.getElementById('python-input-cancel') as HTMLButtonElement;
let finish: (() => void) | undefined;

export function abortPythonInput() {
  finish?.();
}

export const requestPythonInput: RequestPythonInput = (request) => {
  abortPythonInput();
  return new Promise((resolve, reject) => {
    title.textContent = request.title;
    label.textContent = request.message;
    field.setAttribute('aria-label', request.message || 'Введите ответ');
    field.value = request.kind === 'number' && request.initial !== null ? String(request.initial) : '';
    field.inputMode = request.kind === 'number' ? 'decimal' : 'text';
    field.removeAttribute('aria-invalid');
    error.hidden = true;
    error.textContent = '';

    function close() {
      form.removeEventListener('submit', submit);
      cancelButton.removeEventListener('click', cancel);
      dialog.removeEventListener('cancel', cancel);
      finish = undefined;
      dialog.close();
    }

    function cancel(event: Event) {
      event.preventDefault();
      close();
      resolve(null);
    }

    function invalid(reason: string) {
      error.textContent = reason;
      error.hidden = false;
      field.setAttribute('aria-invalid', 'true');
      field.focus();
      field.select();
    }

    function submit(event: Event) {
      event.preventDefault();
      if (request.kind === 'text') {
        const answer = field.value;
        close();
        resolve(answer);
        return;
      }

      const raw = field.value.trim();
      const value = Number(raw);
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw) || !Number.isFinite(value)) {
        invalid('Введите число. Для дробной части используйте точку.');
        return;
      }
      if (request.min !== null && value < request.min) {
        invalid(`Введите число не меньше ${request.min}.`);
        return;
      }
      if (request.max !== null && value > request.max) {
        invalid(`Введите число не больше ${request.max}.`);
        return;
      }
      close();
      resolve(value);
    }

    finish = () => {
      close();
      reject(new Error('Ввод прерван'));
    };
    form.addEventListener('submit', submit);
    cancelButton.addEventListener('click', cancel);
    dialog.addEventListener('cancel', cancel);
    dialog.showModal();
  });
};
