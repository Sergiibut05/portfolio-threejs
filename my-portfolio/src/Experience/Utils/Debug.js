// lil-gui only exists for #debug, so only #debug downloads it.
//
// It used to be a static import, which put it in the production bundle for
// every visitor and never ran. A top-level await keeps the synchronous
// `debug.ui` every subsystem expects at construction time -- this module
// simply finishes loading after the GUI does -- while the import itself turns
// into a separate chunk that is never fetched without the hash.
const DEBUG = window.location.hash === '#debug'
const GUI = DEBUG ? (await import('lil-gui')).default : null

export default class Debug
{
    constructor()
    {
        this.active = DEBUG

        if(this.active)
        {
            this.ui = new GUI()
        }
    }
}
