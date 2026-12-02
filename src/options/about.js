/**
 * 关于页：静态内容，脚本只负责把 manifest 里的版本号填进 #version。
 * 数值一律走 textContent，不用 innerHTML。
 */

function renderVersion() {
  const node = document.getElementById('version');
  if (!node) return;

  let version = '';
  try {
    version = chrome.runtime.getManifest().version || '';
  } catch {
    version = ''; // 非扩展环境（比如直接拖进浏览器打开）时留个占位
  }
  node.textContent = version ? `v${version}` : '—';
}

document.addEventListener('DOMContentLoaded', renderVersion);
