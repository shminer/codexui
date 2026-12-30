import { onMounted, onUnmounted, ref } from 'vue'

export function threadAge(minutes: number) {
  if (minutes < 10) return 'recent'
  if (minutes < 60) return 'hour'
  if (minutes < 1440) return 'day'
  if (minutes < 10080) return 'week'
  return 'older'
}

export function useThreadAge() {
  const minute = ref(Math.floor(Date.now() / 60000))
  function update() {
    if (!document.hidden) minute.value = Math.floor(Date.now() / 60000)
  }
  let timer: number
  onMounted(() => {
    timer = window.setInterval(update, 60000)
    document.addEventListener('visibilitychange', update)
  })
  onUnmounted(() => {
    window.clearInterval(timer)
    document.removeEventListener('visibilitychange', update)
  })
  return (time: number) => Math.max(0, minute.value - Math.floor(time / 60000))
}
