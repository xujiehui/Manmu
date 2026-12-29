'use strict'

const byId = (id) => document.getElementById(id)
const form = byId('workspace-form')
const local = byId('local')
const remote = byId('remote')
const address = byId('address')
const message = byId('message')
const cancel = byId('cancel')
const choose = byId('choose')
const connect = byId('connect')
const retry = byId('retry')

let context
let busy = false

function updateSelection() {
  byId('server').hidden = !remote.checked
  byId('localNote').hidden = remote.checked
  address.disabled = !remote.checked || busy
  connect.textContent = busy ? '正在连接…' : remote.checked ? '连接服务器' : '打开工作区'
}

function display(offline) {
  byId('heading').textContent = offline ? '无法连接工作区' : '选择工作区'
  byId('picker').hidden = offline
  byId('offline').hidden = !offline
  choose.hidden = retry.hidden = !offline
  connect.hidden = offline
  cancel.hidden = !context.canCancel
  updateSelection()
}

function setBusy(value) {
  busy = value
  local.disabled = remote.disabled = choose.disabled = connect.disabled = retry.disabled = value
  retry.textContent = value ? '正在重连…' : '重新连接'
  updateSelection()
}

form.addEventListener('change', (event) => {
  if (event.target.name !== 'kind') return
  message.textContent = ''
  updateSelection()
})
address.addEventListener('input', () => { message.textContent = '' })
choose.addEventListener('click', () => {
  message.textContent = ''
  display(false)
  if (remote.checked) address.focus()
  else local.focus()
})
cancel.addEventListener('click', () => window.workspace.cancel())
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !cancel.hidden) cancel.click()
})
form.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (!context || busy) return
  const target = !retry.hidden
    ? context.target
    : remote.checked
      ? { kind: 'remote', origin: address.value.trim() }
      : { kind: 'local' }
  message.textContent = ''
  setBusy(true)
  try {
    const error = await window.workspace.connect(target)
    if (error === null) return
    message.textContent = error
  } catch {
    message.textContent = '连接失败，请重试。'
  }
  setBusy(false)
  if (!retry.hidden) retry.focus()
  else if (remote.checked) address.focus()
  else connect.focus()
})

async function init() {
  try {
    context = await window.workspace.context()
    remote.checked = context.target.kind === 'remote'
    local.checked = !remote.checked
    address.value = context.target.origin || ''
    byId('target').textContent = remote.checked ? '在线工作区' : '本机工作区'
    byId('origin').textContent = remote.checked ? address.value : ''
    message.textContent = context.message || ''
    display(context.mode === 'offline')
  } catch {
    byId('heading').textContent = '无法读取工作区'
    message.textContent = '请关闭窗口并重新启动漫幕。'
  }
}

init()
