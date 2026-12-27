import './bottle.css'
import Modal from './Modal.js'
import ContactModal from './ContactModal.js'
import { createButton } from './Button.js'
import { t, onLocaleChange } from '../../Utils/gameText.js'

/**
 * BottleModal — the note in the bottle on the beach. One note each time it is
 * opened, in turn, all of them true things about the island; the first one is
 * the invitation to write back. The text is resolved when drawn (gameText.js).
 */
const NOTES = ['hello', 'night', 'dog', 'computer', 'hum', 'crabs', 'sea', 'ball']

export default class BottleModal {
    /** @param {{ onReturn?: () => void }} o  it was given back to the sea */
    constructor({ onReturn } = {}) {
        this.experience = window.experience
        this.index = -1

        this.modal = new Modal({ variant: 'paper', align: 'center', title: t('bottle.title') })
        this.modal.panel.classList.add('fz-bottle')

        this.sheet = _el('div', 'fz-bottle-sheet')
        this.text = _el('p', 'fz-bottle-text')
        this.sign = _el('p', 'fz-bottle-sign')
        const paper = _el('div', 'fz-bottle-paper')
        paper.append(this.text, this.sign)
        this.sheet.appendChild(paper)
        this.modal.append(this.sheet)

        this.reply = createButton({ variant: 'primary', onClick: () => this._reply() })
        this.back = createButton({ variant: 'ghost', onClick: () => { this.modal.close(); onReturn?.() } })
        const row = _el('div', 'fz-btn-row')
        row.append(this.reply, this.back)
        // The press that opened it, still held down, must not press the button
        // that has just taken the focus.
        row.addEventListener('keydown', (e) => { if (e.repeat) e.preventDefault() })
        this.modal.append(row)

        this.modal.onClose(() => this._lock(false))
        this._unsubLocale = onLocaleChange(() => this._render())
    }

    open() {
        if (this.modal.isOpen()) return
        this.index = (this.index + 1) % NOTES.length
        this._render()
        this.sheet.scrollTop = 0
        this._lock(true)
        this.modal.open()
    }

    isOpen() { return this.modal.isOpen() }

    _render() {
        if (this.index < 0) return
        this.modal.setTitle(t('bottle.title'))
        this.text.textContent = t(`bottle.notes.${NOTES[this.index]}`)
        this.sign.textContent = t('bottle.sign')
        this.reply.textContent = t('bottle.reply')
        this.back.textContent = t('bottle.back')
    }

    _reply() {
        this.modal.close()
        // The mailbox's own form when there is one: a half-written message is
        // still there whichever of the two one goes back to.
        const mailbox = this.experience?.world?.mailbox
        const contact = mailbox?.contact || this.contact || new ContactModal()
        if (mailbox) mailbox.contact = contact
        else this.contact = contact
        contact.open()
    }

    _lock(on) {
        const character = this.experience?.world?.character
        if (!character) return
        if (on && this._prevLocked === undefined) {
            this._prevLocked = character.movementLocked
            character.movementLocked = true
        } else if (!on && this._prevLocked !== undefined) {
            character.movementLocked = this._prevLocked
            this._prevLocked = undefined
        }
    }

    destroy() {
        this._unsubLocale()
        this._lock(false)
        this.contact?.destroy()
        this.modal.destroy()
    }
}

function _el(tag, className) {
    const node = document.createElement(tag)
    node.className = className
    return node
}
