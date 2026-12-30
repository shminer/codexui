// Keep this entry CSS-free. Vite loads page styles with the dynamic import.
const data = document.getElementById('markdown-data')!
const file = JSON.parse(data.textContent!)
data.remove()
void Promise.all([import('vue'), import('./MarkdownPage.vue')]).then(([{ createApp }, { default: Page }]) => {
  createApp(Page, { file }).mount('#app')
}).catch(() => {
  const root = document.getElementById('app')!
  const raw = document.createElement('a')
  raw.href = file.rawUrl
  raw.textContent = '查看原文件'
  root.replaceChildren('编辑器加载失败，请刷新重试。', raw)
})
