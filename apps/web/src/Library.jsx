import { voiceOptions } from './voices'
import { useRoute, RouteSelect } from './Routes'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AudioLines,
  BookOpenText,
  Box,
  Check,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Download,
  Film,
  Heart,
  History,
  ImagePlus,
  Images,
  Layers,
  ListTree,
  MapPin,
  Palette,
  Plus,
  Save,
  Scissors,
  Search,
  Sparkles,
  Trash2,
  Upload,
  UserRound,
  UsersRound,
  WandSparkles,
  X,
} from 'lucide-react'
import {
  scriptSections,
  splitEpisodes,
  parseScript,
  readBoard,
  createShots,
  shotCast,
  versionHistory,
  assetVersions,
  assetUsage,
} from '@manmu/core/script'
import { pad } from './data'
import './library.css'

function Popup({ title, children, close, buttons, wide }) {
  const dialog = useRef(null)
  useEffect(() => {
    const node = dialog.current
    node.showModal()
    return () => node.close()
  }, [])
  return (
    <dialog className={wide ? 'lib-wide' : ''} ref={dialog} aria-label={title} onCancel={close}>
      <div className="lib-line">
        <h3>{title}</h3>
        <button title="关闭" onClick={close}>
          <X />
        </button>
      </div>
      <div className="lib-body">{children}</div>
      <div className="lib-actions">
        <button onClick={close}>取消</button>
        {buttons}
      </div>
    </dialog>
  )
}

const types = { 角色: UserRound, 场景: MapPin, 道具: Box, 图片: Images, 视频: Film, 音频: AudioLines }
const concepts = ['角色', '场景', '道具']

function Preview({ asset, full }) {
  const Icon = types[asset.type] || Images
  if (!asset.url)
    return (
      <div className="lib-placeholder">
        <Icon />
      </div>
    )
  if (asset.type === '视频')
    return <video src={asset.url} muted={!full} preload="metadata" controls={full} playsInline />
  if (asset.type === '音频')
    return full ? (
      <audio controls src={asset.url} />
    ) : (
      <div className="lib-placeholder">
        <AudioLines />
      </div>
    )
  return <img src={asset.url} alt="" loading="lazy" />
}

function Assets(t) {
  const { capabilities, project, patch, notify, readOnly, upload, generate } = t
  const drawing = useRoute(t, 'image', project.id)
  const [filter, setFilter] = useState('全部')
  const [query, setQuery] = useState('')
  const [selected, select] = useState('')
  const [detail, setDetail] = useState(false)
  const [dialog, setDialog] = useState(null)
  const [busy, setBusy] = useState('')
  const [favorites, favorite] = useState(false)
  const newFiles = useRef()
  const versionFile = useRef()
  const { assets } = project
  const live = useRef()
  live.current = { assets, patch, readOnly }
  useEffect(
    () => () => {
      live.current = null
    },
    [],
  )
  const shown = assets.filter(
    (a) =>
      (filter === '全部' || a.type === filter) &&
      (!favorites || a.favorite) &&
      (a.name + ' ' + a.description).toLowerCase().includes(query.trim().toLowerCase()),
  )
  const asset = shown.find((a) => a.id === selected) || shown[0]
  const versions = asset ? assetVersions(asset) : []
  const usage = useMemo(() => asset ? assetUsage(project, asset) : [], [project, asset])
  const locked = !!busy || readOnly
  const close = () => setDialog(null)
  const change = (fields) =>
    patch({ assets: assets.map((a) => (a.id === asset.id ? { ...a, ...fields } : a)) })
  const add = (rows) => {
    const latest = live.current
    if (!rows.length || !latest || latest.readOnly) return
    latest.patch({ assets: [...rows, ...latest.assets] })
    select(rows[0].id)
    setDetail(true)
    setFilter('全部')
    setQuery('')
    favorite(false)
    close()
  }
  const saveVersion = (url, tag) => {
    const latest = live.current
    if (!latest || latest.readOnly) return
    const current = latest.assets.find((a) => a.id === asset.id)
    if (!current) return
    const version = { url, name: tag, description: asset.description, date: Date.now() }
    const updates = { versions: [version, ...assetVersions(current)] }
    if (!current.url) updates.url = url
    latest.patch({ assets: latest.assets.map((a) => (a.id === current.id ? { ...a, ...updates } : a)) })
    notify(current.url ? '已添加候选版本' : '素材已更新')
  }
  const importFiles = async (list) => {
    if (locked || !list.length) return
    const uploaded = []
    const failures = []
    for (const file of list) {
      setBusy('上传中 ' + (1 + uploaded.length + failures.length) + ' / ' + list.length)
      const type = { video: '视频', audio: '音频', image: '图片' }[file.type.split('/')[0]]
      try {
        if (!type) throw Error('文件类型不支持')
        const url = await upload(file)
        const name = file.name.replace(/\.[^.]+$/, '') || file.name
        uploaded.push(newAsset(name, type === '图片' && concepts.includes(filter) ? filter : type, url))
      } catch (e) {
        failures.push(file.name + '：' + e.message)
      }
    }
    setBusy('')
    add(uploaded)
    notify(failures[0] || '已导入 ' + uploaded.length + ' 份素材')
  }
  const newVersion = async (file) => {
    if (file && !file.type.startsWith('image/')) return notify('请选择图片文件')
    setBusy(file ? '上传中' : 'AI 绘制中')
    try {
      if (file) saveVersion(await upload(file), '上传图片')
      else {
        const prompt = [
          project.style,
          asset.type + '设定图：' + asset.name,
          asset.description,
          asset.type === '角色' ? '全身单人，清晰正面，背景简洁，无文字' : '无文字',
        ]
          .filter(Boolean)
          .join('。')
        const ratio = asset.type === '角色' ? '9:16' : project.ratio
        const { url } = await generate({
          type: 'image',
          route: drawing.value,
          label: '绘制 · ' + asset.name,
          input: { prompt, ratio, reference: asset.url || undefined },
        })
        if (url) saveVersion(url, 'AI 绘制')
      }
    } catch (e) {
      if (e.message) notify(e.message)
    } finally {
      if (!file) drawing.clear()
      setBusy('')
    }
  }
  const remove = () => {
    if (usage.length) return notify('请先解除引用')
    patch({ assets: assets.filter((a) => a.id !== asset.id) })
    setDetail(false)
    close()
  }
  const editableImage = asset && !['视频', '音频'].includes(asset.type)
  return (
    <section className="manmu-library lib-assets">
      <div className="lib-toolbar">
        <h2>
          <Images />
          项目资产 <small>{assets.length}</small>
        </h2>
        {busy && <strong role="status">{busy}</strong>}
        <button onClick={() => setDialog({ type: 'style', style: project.style || '' })}>
          <Palette />
          项目画风
        </button>
        <button disabled={locked} onClick={() => newFiles.current.click()}>
          <Upload />
          批量上传
        </button>
        <input
          ref={newFiles}
          type="file"
          multiple
          accept="image/*,audio/*,video/*"
          hidden
          onChange={(e) => {
            importFiles([...e.target.files])
            e.target.value = ''
          }}
        />
        <button
          disabled={locked}
          className="lib-primary"
          onClick={() =>
            setDialog({ type: 'create', category: concepts.includes(filter) ? filter : '角色', name: '' })
          }
        >
          <Plus />
          新建设定
        </button>
      </div>
      <div className={'lib-columns' + (detail && asset ? ' lib-detail-open' : '')}>
        <div
          className="lib-gallery"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            importFiles([...e.dataTransfer.files])
          }}
        >
          <div className="lib-search">
            <label>
              <Search />
              <input
                type="search"
                aria-label="搜索名称或描述"
                placeholder="搜索名称或描述"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <button
              onClick={() => favorite(!favorites)}
              title="只看收藏"
              aria-pressed={favorites}
              className={favorites ? 'lib-active' : ''}
            >
              <Heart fill={favorites ? 'currentColor' : 'none'} />
            </button>
          </div>
          <div className="lib-filter">
            {['全部', ...Object.keys(types)].map((type) => (
              <button
                key={type}
                aria-pressed={filter === type}
                className={filter === type ? 'lib-active' : ''}
                onClick={() => setFilter(type)}
              >
                {type}
              </button>
            ))}
          </div>
          <div className="lib-grid">
            {shown.map((item) => (
              <button
                key={item.id}
                aria-pressed={asset.id === item.id}
                className={asset.id === item.id ? 'lib-active' : ''}
                onClick={() => {
                  select(item.id)
                  setDetail(true)
                }}
              >
                <div className="lib-frame">
                  <Preview asset={item} />
                  {item.versions?.length > 0 && (
                    <span className="lib-version-count">
                      <Layers /> {assetVersions(item).length} 版
                    </span>
                  )}
                </div>
                <div className="lib-caption">
                  <span title={item.name}>{item.name || '未命名'}</span>
                  {item.favorite && <Heart fill="currentColor" />}
                  <small>{item.type}</small>
                </div>
              </button>
            ))}
          </div>
          {!shown.length && (
            <div className="lib-empty">
              <Images />
              {assets.length ? '没有匹配的素材' : '暂无项目资产'}
              {!!assets.length && (
                <button onClick={() => { setFilter('全部'); setQuery(''); favorite(false) }}>
                  清除筛选
                </button>
              )}
            </div>
          )}
        </div>
        {asset && (
          <div key={asset.id} className="lib-properties">
            <div className="lib-line">
              <button className="lib-back" title="返回资产库" onClick={() => setDetail(false)}>
                <ChevronLeft />
              </button>
              <h3>{asset.type}详情</h3>
              <button
                disabled={locked}
                title={asset.favorite ? '取消收藏' : '收藏'}
                onClick={() => change({ favorite: !asset.favorite })}
              >
                <Heart fill={asset.favorite ? 'currentColor' : 'none'} />
              </button>
              {asset.url && (
                <a href={asset.url} download title="下载素材">
                  <Download />
                </a>
              )}
              <button disabled={locked} title="移除素材" onClick={() => setDialog({ type: 'delete' })}>
                <Trash2 />
              </button>
            </div>
            <div className="lib-preview">
              <Preview asset={asset} full />
            </div>
            <div className="lib-line lib-summary">
              <span>{editableImage ? (asset.url ? '默认参考' : '暂无参考图') : asset.type}</span>
              <small>{usage.length ? usage.length + ' 集引用' : '尚未引用'}</small>
            </div>
            {editableImage && (
              <div className="lib-line">
                <button disabled={locked} onClick={() => versionFile.current.click()}>
                  <ImagePlus />
                  上传版本
                </button>
                <input
                  type="file"
                  hidden
                  ref={versionFile}
                  accept="image/*"
                  onChange={(e) => {
                    if (e.target.files[0]) newVersion(e.target.files[0])
                    e.target.value = ''
                  }}
                />
                <button disabled={locked} onClick={() => newVersion()}>
                  <Sparkles />
                  AI 绘制
                </button>
              </div>
            )}
            {editableImage && <RouteSelect {...drawing.props} disabled={locked} />}
            <label>
              名称
              <input
                value={asset.name}
                maxLength={120}
                readOnly={locked}
                onChange={(e) => change({ name: e.target.value })}
              />
            </label>
            <label>
              设定描述
              <textarea
                rows={4}
                value={asset.description || ''}
                readOnly={locked}
                maxLength={2000}
                onChange={(e) => change({ description: e.target.value })}
              />
            </label>
            {asset.type === '角色' && (
              <label>
                配音音色
                <select
                  disabled={locked}
                  value={asset.voice || ''}
                  onChange={(e) => change({ voice: e.target.value })}
                >
                  <option value="">默认音色</option>
                  {voiceOptions(capabilities, asset.voice).map(([v, label]) => (
                    <option key={v} value={v}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {editableImage && versions.length > 0 && (
              <>
                <hr />
                <h3>
                  {asset.type === '角色' ? '造型版本' : '参考版本'} <small>{versions.length}</small>
                </h3>
                <div className="lib-versions">
                  {versions.map((v, i) => (
                    <button
                      key={i}
                      title={v.name}
                      aria-label={v.name + (asset.url === v.url ? '，默认参考' : '')}
                      onClick={() => setDialog({ type: 'version', v })}
                      className={asset.url === v.url ? 'lib-active' : ''}
                    >
                      <img src={v.url} alt={v.name} />
                      {asset.url === v.url && <Check />}
                    </button>
                  ))}
                </div>
              </>
            )}
            <hr />
            <h3>
              剧集引用 <small>{usage.length}</small>
            </h3>
            {usage.map((u, i) => (
              <div key={i} className="lib-line">
                <span>{u.name}</span>
                <small>
                  {u.uses} 镜 {u.track ? '· 音轨' : ''}
                </small>
              </div>
            ))}
          </div>
        )}
      </div>
      {dialog?.type === 'version' && (
        <Popup
          title={dialog.v.name}
          close={close}
          buttons={
            <button
              className="lib-primary"
              disabled={locked || asset.url === dialog.v.url}
              onClick={() => {
                change({ url: dialog.v.url, versions })
                close()
              }}
            >
              <Check />
              设为默认参考
            </button>
          }
        >
          <img className="lib-detail" src={dialog.v.url} alt="参考图" />
          {dialog.v.description && <p>{dialog.v.description}</p>}
        </Popup>
      )}
      {dialog?.type === 'create' && (
        <Popup
          title="新建设定"
          close={close}
          buttons={
            <button
              className="lib-primary"
              disabled={locked || !dialog.name.trim()}
              onClick={() => add([newAsset(dialog.name.trim(), dialog.category)])}
            >
              创建
            </button>
          }
        >
          <label>
            类型
            <select
              value={dialog.category}
              onChange={(e) => setDialog({ ...dialog, category: e.target.value })}
            >
              {concepts.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <label>
            名称
            <input
              value={dialog.name}
              maxLength={80}
              onChange={(e) => setDialog({ ...dialog, name: e.target.value })}
            />
          </label>
        </Popup>
      )}
      {dialog?.type === 'delete' && (
        <Popup
          title={'移除「' + asset.name + '」'}
          close={close}
          buttons={
            <button className="lib-danger" disabled={locked || !!usage.length} onClick={remove}>
              移除
            </button>
          }
        >
          <p>
            {usage.length
              ? '该素材仍被 ' + usage.length + ' 集引用，暂不可移除。'
              : '确认从项目中移除此素材和所有版本？'}
          </p>
        </Popup>
      )}
      {dialog?.type === 'style' && (
        <Popup
          title="项目画风"
          close={close}
          buttons={
            <button
              disabled={locked}
              className="lib-primary"
              onClick={() => {
                patch({ style: dialog.style })
                close()
              }}
            >
              保存画风
            </button>
          }
        >
          <div className="lib-filter">
            {['国漫', '日系漫画', '水墨', '绘本', '赛博朋克'].map((style) => (
              <button
                key={style}
                disabled={locked}
                className={style === dialog.style ? 'lib-active' : ''}
                onClick={() => setDialog({ ...dialog, style })}
              >
                {style}
              </button>
            ))}
          </div>
          <label>
            风格描述
            <textarea
              readOnly={locked}
              rows={5}
              value={dialog.style}
              onChange={(e) => setDialog({ ...dialog, style: e.target.value })}
            />
          </label>
        </Popup>
      )}
    </section>
  )
}

export default function Library(props) {
  return props.page === 'script' ? <Script key={props.episode.id} {...props} /> : <Assets {...props} />
}

function SplitDialog({ script, close, apply }) {
  const [byChapter, setChapter] = useState(() => scriptSections(script, true).length > 1)
  const [seconds, setSeconds] = useState(90)
  const episodes = useMemo(() => splitEpisodes(script, byChapter, seconds), [script, byChapter, seconds])
  return (
    <Popup
      title="拆分剧集"
      close={close}
      buttons={
        <button
          className="lib-primary"
          disabled={episodes.length < 2 || episodes.length > 100}
          onClick={() => apply(episodes)}
        >
          新增 {episodes.length} 集
        </button>
      }
    >
      <div className="lib-line">
        <select
          aria-label="拆分方式"
          value={byChapter ? 'chapter' : 'time'}
          onChange={(e) => setChapter(e.target.value === 'chapter')}
        >
          <option value="chapter">按章节标题</option>
          <option value="time">按预估时长</option>
        </select>
        {!byChapter && (
          <select aria-label="目标时长" value={seconds} onChange={(e) => setSeconds(+e.target.value)}>
            {[60, 90, 120, 180].map((s) => (
              <option value={s} key={s}>
                {s} 秒 / 集
              </option>
            ))}
          </select>
        )}
      </div>
      <p>
        {episodes.length < 2
          ? '未找到可拆分的段落，请更换拆分方式。'
          : episodes.length > 100
            ? '单次最多拆分 100 集，请分段导入。'
            : '将追加新剧集，保留当前剧本和镜头。'}
      </p>
      {episodes.slice(0, 100).map((ep, i) => (
        <div key={i} className="lib-result">
          <strong>
            {i + 1}. {ep.name}
          </strong>
          <span>{ep.script.trim().slice(0, 60)}</span>
        </div>
      ))}
    </Popup>
  )
}

function newAsset(name, type = '角色', url = '') {
  return { id: crypto.randomUUID(), type, name, description: '', url }
}

const boardPrompt =
  '将剧本转为连贯的分镜，完全保留台词。仅返回合法 JSON 数组，最多 60 镜。每项必须有 scene(场景), description(画面描述), dialogue(台词或空字符串), speaker(说话者姓名或旁白), duration(秒数), motion(固定/推近/拉远/左移/右移), framing(远景/全景/中景/近景/特写)。'
const adaptPrompt =
  '保留人物姓名、叙事逻辑和重要情节，改编为可拍摄的短篇漫画剧本。场景标题格式为“场景 1：地点”，动作说明以“△”起头，台词与旁白采用“姓名：内容”独占一行。只输出剧本正文。'

function Script(t) {
  const { project, episode, patch, patchEpisode, generate, readOnly, notify, go } = t
  const writing = useRoute(t, 'text', episode.id)
  const [dialog, setDialog] = useState(null)
  const [busy, setBusy] = useState('')
  const [guidance, setGuidance] = useState('')
  const [sectionIndex, setIndex] = useState(0)
  const input = useRef(null)
  const editor = useRef(null)
  const { script = '', scriptHistory = [] } = episode
  const { assets } = project
  const sections = useMemo(() => scriptSections(script), [script])
  const board = useMemo(() => parseScript(script), [script])
  const names = shotCast(board)
  const findRole = (name) => assets.find((a) => a.type === '角色' && a.name === name)
  const newcomers = names.filter((n) => !findRole(n))
  const close = () => setDialog(null)
  const canEdit = !busy && !readOnly
  const canUse = canEdit && !!script.trim()
  const jumpTo = (i) => {
    const node = editor.current
    const { start, end } = sections[i]
    node.focus()
    node.setSelectionRange(start, end)
    node.scrollTop = (start / script.length) * node.scrollHeight
    setIndex(i)
  }
  const compare = (text, title) => setDialog({ type: 'compare', text, title })
  const importText = async (file) => {
    if (!file) return
    if (file.size > 15e6) return notify('文件超过 15 MB')
    setBusy('读取文件中')
    try {
      let text
      if (/\.docx$/i.test(file.name)) {
        const { default: mammoth } = await import('mammoth/mammoth.browser.js')
        text = (await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() })).value
      } else if (/\.(txt|md|markdown)$/i.test(file.name)) text = await file.text()
      else return notify('仅支持 TXT、Markdown 和 DOCX 文件')
      if (!text.trim()) return notify('文档中没有可用的文字')
      if (text.length > 100000) return notify('单篇限 10 万字，请分段导入')
      compare(text.replace(/\r\n?/g, '\n'), '导入剧本 · ' + file.name)
    } catch {
      notify('无法读取文件，请检查格式或加密设置')
    } finally {
      setBusy('')
    }
  }
  const edit = async (toBoard) => {
    const label = toBoard ? 'AI 拆镜' : 'AI 改编'
    const prompt = [toBoard ? boardPrompt : adaptPrompt, guidance, script].join('\n')
    if (prompt.length > 30000) return notify('AI 单次最多处理 3 万字，请先拆集')
    setBusy(label + '中')
    try {
      const { text } = await generate({
        type: 'text',
        route: writing.value,
        label: label + ' · ' + episode.name,
        input: { prompt },
      })
      if (toBoard) {
        try {
          setDialog({ type: 'board', rows: readBoard(text) })
        } catch {
          notify('未返回有效分镜，可在任务记录中查看原文')
        }
      } else if (text?.trim()) compare(text, 'AI 改编')
    } catch (e) {
      if (e.message) notify(e.message)
    } finally {
      writing.clear()
      setBusy('')
    }
  }
  const addEpisodes = (drafts) => {
    patch({
      episodes: [
        ...project.episodes,
        ...drafts.map((row) => ({ ...row, id: crypto.randomUUID(), shots: [] })),
      ],
    })
    close()
    notify('已新增 ' + drafts.length + ' 集')
  }
  const acceptScript = () => {
    patchEpisode({ script: dialog.text, scriptHistory: versionHistory(episode, '修改前') })
    setIndex(0)
    close()
    editor.current.scrollTop = 0
  }
  const acceptBoard = () => {
    const cast = shotCast(dialog.rows).filter((n) => !findRole(n))
    const library = [...assets, ...cast.map((n) => newAsset(n))]
    const shots = [...episode.shots, ...createShots(dialog.rows, library)]
    patch({
      assets: library,
      episodes: project.episodes.map((ep) => (ep.id === episode.id ? { ...ep, shots } : ep)),
    })
    close()
    go('board')
    notify('已新增 ' + dialog.rows.length + ' 个镜头')
  }

  return (
    <section className="manmu-library lib-script">
      <div className="lib-toolbar">
        <h2>
          <BookOpenText /> 剧本创作
        </h2>
        <button disabled={!canEdit} onClick={() => input.current.click()}>
          <Upload />
          导入剧本
        </button>
        <input
          hidden
          type="file"
          ref={input}
          accept=".docx,.txt,.md,.markdown"
          onChange={(e) => {
            importText(e.target.files[0])
            e.target.value = ''
          }}
        />
        <button disabled={!canUse} onClick={() => setDialog({ type: 'split' })}>
          <Scissors />
          拆分剧集
        </button>
        <button title="历史版本" onClick={() => setDialog({ type: 'history' })}>
          <History />
        </button>
        <button
          className="lib-primary"
          disabled={!canUse || !board.length}
          onClick={() => setDialog({ type: 'board', rows: board })}
        >
          <Clapperboard />
          转为分镜
        </button>
      </div>
      <div className="lib-columns">
        <div className="lib-outline">
          <h3>
            <ListTree /> 场次目录 <small>{sections.length}</small>
          </h3>
          {sections.map((s, i) => (
            <button
              key={s.start}
              className={i === sectionIndex ? 'lib-active' : ''}
              title={s.name}
              onClick={() => jumpTo(i)}
            >
              <small>{String(i + 1).padStart(2, '0')}</small>
              <span>{s.name}</span>
            </button>
          ))}
        </div>
        <div className="lib-editor">
          <div className="lib-line">
            <h3>{episode.name}</h3>
            <button
              title="保存历史版本"
              disabled={!canUse || script === scriptHistory[0]?.text}
              onClick={() => {
                patchEpisode({ scriptHistory: versionHistory(episode, '手动保存') })
                notify('版本已保存')
              }}
            >
              <Save />
            </button>
          </div>
          {sections.length > 1 && (
            <select
              className="lib-jump"
              aria-label="场次目录"
              value={sectionIndex}
              onChange={(e) => jumpTo(Number(e.target.value))}
            >
              {sections.map((s, i) => <option key={s.start} value={i}>{pad(i + 1)} · {s.name}</option>)}
            </select>
          )}
          <textarea
            spellCheck={false}
            aria-label="剧本正文"
            placeholder="输入小说或剧本正文…"
            ref={editor}
            readOnly={!canEdit}
            value={script}
            maxLength={100000}
            onChange={(e) => patchEpisode({ script: e.target.value })}
            onSelect={(e) =>
              setIndex(
                Math.max(
                  0,
                  sections.findLastIndex((s) => s.start <= e.target.selectionStart),
                ),
              )
            }
          />
          <div className="lib-line lib-stats">
            <span>{script.replace(/\s/g, '').length} 字</span>
            <span>{board.length} 镜</span>
            <span>预计 {board.reduce((n, row) => n + row.duration, 0)} 秒</span>
            <strong>{busy}</strong>
          </div>
        </div>
        <div className="lib-properties">
          <h3>
            <WandSparkles /> AI 编剧
          </h3>
          <RouteSelect {...writing.props} disabled={!!busy} />
          <textarea
            rows={4}
            value={guidance}
            maxLength={1000}
            placeholder="改编要求，如加强开场悬念…"
            aria-label="改编要求"
            onChange={(e) => setGuidance(e.target.value)}
          />
          <div className="lib-line">
            <button disabled={!canUse} onClick={() => edit(false)}>
              <Sparkles />
              AI 改编
            </button>
            <button disabled={!canUse} onClick={() => edit(true)}>
              <Film />
              AI 拆镜
            </button>
          </div>
          <hr />
          <h3>
            <UsersRound />
            对白人物 <small>{names.length}</small>
          </h3>
          {!names.length && <p>未识别到署名台词</p>}
          {names.map((name) => (
            <div key={name} className="lib-line lib-person">
              {findRole(name)?.url ? <img src={findRole(name).url} alt="" /> : <UserRound />}
              <span>{name}</span>
              {findRole(name) ? (
                <button title="查看资产" onClick={() => go('assets')}>
                  <ChevronRight />
                </button>
              ) : (
                <button
                  title="创建角色"
                  disabled={!canEdit}
                  onClick={() => patch({ assets: [...assets, newAsset(name)] })}
                >
                  <Plus />
                </button>
              )}
            </div>
          ))}
          {newcomers.length > 1 && (
            <button
              disabled={!canEdit}
              onClick={() => patch({ assets: [...assets, ...newcomers.map((n) => newAsset(n))] })}
            >
              <Plus />
              添加 {newcomers.length} 个新角色
            </button>
          )}
        </div>
      </div>
      {dialog?.type === 'history' && (
        <Popup title="历史版本" close={close}>
          {!scriptHistory.length && <p>还没有历史版本</p>}
          {scriptHistory.map((v, i) => (
            <button key={i} className="lib-result" onClick={() => compare(v.text, '恢复版本')}>
              <strong>
                {v.label} · {new Date(v.date).toLocaleString('zh-CN')}
              </strong>
              <span>{v.text.slice(0, 50)}</span>
            </button>
          ))}
        </Popup>
      )}
      {dialog?.type === 'split' && <SplitDialog script={script} close={close} apply={addEpisodes} />}
      {dialog?.type === 'compare' && (
        <Popup
          wide
          title={dialog.title}
          close={close}
          buttons={
            <button
              className="lib-primary"
              disabled={!canEdit || dialog.text === script}
              onClick={acceptScript}
            >
              <Check />
              应用到本集
            </button>
          }
        >
          <div className="lib-compare">
            {script && (
              <label>
                当前剧本
                <textarea readOnly value={script} />
              </label>
            )}
            <label>
              新版本
              <textarea readOnly value={dialog.text} />
            </label>
          </div>
        </Popup>
      )}
      {dialog?.type === 'board' && (
        <Popup
          wide
          title={'分镜预览 · ' + dialog.rows.length + ' 镜'}
          close={close}
          buttons={
            <button
              className="lib-primary"
              disabled={!canEdit || dialog.rows.length > 300}
              onClick={acceptBoard}
            >
              <Check />
              {episode.shots.length ? '追加到本集' : '创建分镜'}
            </button>
          }
        >
          {dialog.rows.length > 300 && <p>本次超过 300 镜，请先拆分剧集。</p>}
          {dialog.rows.slice(0, 300).map((row, i) => (
            <div className="lib-result" key={i}>
              <strong>
                {pad(episode.shots.length + i + 1)}　{row.scene} · {row.framing} · {row.duration} 秒
              </strong>
              <span>{row.description}</span>
              {row.dialogue && !row.description.includes(row.dialogue) && (
                <span>
                  {row.speaker}：{row.dialogue}
                </span>
              )}
            </div>
          ))}
        </Popup>
      )}
    </section>
  )
}
