// Run with playwright-cli run-code --filename on an isolated Chinese DSH
// conversation with companion dictation enabled and a silent WAV as its mic.
async (page) => {
  const buddy = page.getByRole('button', { name: /^汐汐 · / });
  const activity = (phase) => page.locator(`[data-voice-activity="${phase}"]`);
  const draft = page.getByRole('textbox', { name: /描述你想要构建的内容/ });
  const text = '静音重录时保留这段草稿';
  await draft.fill(text);
  await page.getByRole('button', { name: '汐汐 · 开始语音输入' }).waitFor();

  for (let round = 0; round < 3; round++) {
    await buddy.click();
    await activity('recording').waitFor();
    await page.getByRole('button', { name: '汐汐 · 停止并识别' }).waitFor();
    // Capture a full second of silent samples through the real recorder.
    await page.waitForTimeout(1100);
    await buddy.click();
    await activity('feedback').getByText('未识别到语音').waitFor({ timeout: 30000 });
    await page.getByRole('button', { name: '汐汐 · 重新录音' }).waitFor();
  }

  await activity('feedback').getByRole('button', { name: '取消' }).click();
  await page.getByRole('button', { name: '汐汐 · 开始语音输入' }).waitFor();
  if ((await draft.evaluate((el) => el.value ?? el.innerText)) !== text)
    throw new Error('重新录音后草稿内容发生变化');
}
