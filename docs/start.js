'use strict';
const button = document.getElementById('try');
const result = document.getElementById('result');
button.onclick = async () => {
  button.disabled = true;
  result.textContent = '正在本机翻译…';
  try {
    const response = await chrome.runtime.sendMessage({
      type: 'bundledText', text: document.getElementById('sample').textContent
    });
    result.textContent = response?.text || response?.error || '请重新打开扩展再试一次。';
  } catch (error) { result.textContent = error.message; }
  finally { button.disabled = false; }
};
