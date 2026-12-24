// Progressive enhancement for command boxes: the buttons stay hidden without JavaScript.
for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-copy]')) {
  button.hidden = false;
  button.addEventListener('click', async () => {
    const status = button.parentElement?.querySelector('[role="status"]');
    let message = 'Copied';
    try {
      await navigator.clipboard.writeText(button.dataset.copy ?? '');
    } catch {
      message = 'Copy failed. Select the text and copy it yourself.';
    }
    if (status) status.textContent = message;
  });
}
