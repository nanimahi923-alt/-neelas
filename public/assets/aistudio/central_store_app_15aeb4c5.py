import re
import json
import sqlite3, tkinter as tk, os, shutil, zipfile
from tkinter import ttk, messagebox, filedialog
from datetime import datetime, timedelta
from pathlib import Path
import time as _time_mod
_BaseCombobox=ttk.Combobox     # keep the ORIGINAL class (ttk.Combobox is replaced below)
class _TypeSelectCombobox(_BaseCombobox):
    """V5: a normal (readonly) combobox ignores typing. Here you can TYPE the name (ex: jubilee traders) and it
    selects the matching entry; it is accepted after a short pause, or on Enter / Tab / click away.
    Used automatically for every readonly dropdown in the software (vendor, department, category, UOM ...)."""
    def __init__(self,*a,**k):
        _BaseCombobox.__init__(self,*a,**k)
        self._ts_buf=''; self._ts_t=0.0; self._ts_job=None; self._ts_last=None
        self.bind('<KeyPress>',self._ts_key,add='+')
        self.bind('<FocusIn>',self._ts_focus,add='+')
        self.bind('<FocusOut>',self._ts_commit,add='+')
        self.bind('<<ComboboxSelected>>',self._ts_synced,add='+')
    def _ts_focus(self,e=None): self._ts_buf=''; self._ts_last=self.get()
    def _ts_synced(self,e=None): self._ts_last=self.get()
    def _ts_key(self,e):
        try:
            if str(self.cget('state'))!='readonly': return
        except Exception: return
        ks=e.keysym
        if ks in ('Return','KP_Enter'):
            self._ts_commit(); return
        if ks in ('Tab','ISO_Left_Tab','Escape','Up','Down','Left','Right','Home','End','Prior','Next','F4','Shift_L','Shift_R','Control_L','Control_R','Alt_L','Alt_R','Caps_Lock'): return
        if ks=='BackSpace': self._ts_buf=self._ts_buf[:-1]
        elif e.char and e.char.isprintable() and not (e.state & 0x4):
            if _time_mod.time()-self._ts_t>1.6: self._ts_buf=''
            self._ts_buf+=e.char
        else: return
        self._ts_t=_time_mod.time()
        t=self._ts_buf.strip().lower()
        if t:
            vals=[str(v) for v in self.tk.splitlist(self.cget('values'))]
            hit=next((v for v in vals if v.lower().startswith(t)),None)
            if hit is None: hit=next((v for v in vals if t in v.lower()),None)
            if hit is not None: self.set(hit)
        if self._ts_job is not None:
            try: self.after_cancel(self._ts_job)
            except Exception: pass
        self._ts_job=self.after(900,self._ts_commit)
        return 'break'
    def _ts_commit(self,e=None):
        self._ts_job=None
        cur=self.get()
        if self._ts_last is not None and cur!=self._ts_last:
            self._ts_last=cur
            try: self.event_generate('<<ComboboxSelected>>')
            except Exception: pass
ttk.Combobox=_TypeSelectCombobox


BASE=Path(__file__).resolve().parent
APPDATA=Path(os.environ.get('LOCALAPPDATA', str(BASE))) / 'CentralStoreInventory'
APPDATA.mkdir(parents=True, exist_ok=True)
BACKUP_DIR=APPDATA/'Backups'
BACKUP_DIR.mkdir(parents=True, exist_ok=True)

# V112 previously opened SQLite directly over the Windows UNC share.
# That can allow reads but fail on SQLite journal/write operations with
# "disk I/O error". This PC-2 FIXED build uses a LOCAL SQLite database.
# On first run only, the existing shared database is copied safely into
# AppData using SQLite's backup API. Nothing is deleted or recreated.
# Portable mode: use the existing inventory.db in this folder whenever present.
# The package's inventory_seed.db is ONLY a first-run seed; it is never copied over
# an existing inventory.db, so installing an updated ZIP cannot overwrite live data.
LOCAL_DB=BASE/'central_store.db'
SEED_DB=BASE/'central_store_seed.db'
if not LOCAL_DB.exists() and SEED_DB.exists():
    try:
        shutil.copy2(SEED_DB, LOCAL_DB)
    except Exception as seed_error:
        print('Could not initialize database from seed:', seed_error)
DB_PATH=LOCAL_DB
DB=str(DB_PATH)

# ======================================================================
# V3 ADDITIONS: user login + roles, optional multi-device (server) mode
# ======================================================================
import sys, threading, hashlib, hmac, secrets, socket, subprocess
import http.client, urllib.parse
try:
    import whatsapp_po as wa          # WhatsApp + PDF helper (same folder as this file)
except Exception as _wa_err:
    wa=None; print('whatsapp_po.py could not be loaded:',_wa_err)

SERVER_CFG=BASE/'server.cfg'
SERVER_URL=''
try:
    if SERVER_CFG.exists():
        SERVER_URL=str(json.loads(SERVER_CFG.read_text(encoding='utf-8-sig')).get('server_url','')).strip().rstrip('/')
except Exception as _e:
    print('server.cfg could not be read:',_e)
REMOTE_MODE=bool(SERVER_URL)          # True = this PC talks to the central server, False = local inventory.db
SERVER_CFG_PROBLEM=''
if not REMOTE_MODE:
    if (BASE/'server.cfg.txt').exists(): SERVER_CFG_PROBLEM='Found "server.cfg.txt" in the program folder. Rename it to "server.cfg" (no .txt), then restart.'
    elif SERVER_CFG.exists(): SERVER_CFG_PROBLEM='server.cfg is present but could not be read or has no "server_url". Use straight quotes: {"server_url": "http://127.0.0.1:8765"}'
SESSION={'user':'','role':'','location':'','allowed_tabs':'','token':''}

ROLES=['ADMIN','MANAGER','STORE','ACCOUNTS','VIEWER','VIEW_ALL']
ROLE_DEFAULT_TABS={
    'ADMIN':None,
    'MANAGER':'ALL_EXCEPT_USERS',
    'STORE':['Item Master','Purchase Order','Purchase Entry','Photo Invoice Upload','Dispatch','Wastage','Opening Stock','Current Stock'],
    'ACCOUNTS':['Vendor Master','Vendor Payments','Reports','Dashboard'],
    'VIEWER':['Reports','Current Stock','Dashboard'],
    'VIEW_ALL':'ALL_EXCEPT_USERS',
}

def _hash_pw(pw,salt=None,iters=200000):
    salt=salt or secrets.token_hex(16)
    dk=hashlib.pbkdf2_hmac('sha256',pw.encode('utf-8'),salt.encode('ascii'),iters).hex()
    return f'pbkdf2${iters}${salt}${dk}'
def _check_pw(pw,stored):
    try:
        _,iters,salt,dk=str(stored).split('$')
        test=hashlib.pbkdf2_hmac('sha256',pw.encode('utf-8'),salt.encode('ascii'),int(iters)).hex()
        return hmac.compare_digest(test,dk)
    except Exception:
        return False

AUTH_SQL=[
 "CREATE TABLE IF NOT EXISTS app_users(id INTEGER PRIMARY KEY,username TEXT UNIQUE COLLATE NOCASE,pw_hash TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'STORE',location TEXT DEFAULT '',allowed_tabs TEXT DEFAULT '',active INTEGER DEFAULT 1,created_at TEXT,last_login TEXT)",
 "CREATE TABLE IF NOT EXISTS login_log(id INTEGER PRIMARY KEY,dt TEXT,username TEXT,location TEXT,device TEXT,result TEXT)",
]
def _auth_tables(c):
    for s in AUTH_SQL: c.execute(s)
    c.commit()
def _now_s(): return datetime.now().strftime('%Y-%m-%d %H:%M:%S')

# ---------- local (single PC) authentication ----------
def _local_auth_conn():
    c=sqlite3.connect(DB,timeout=30); _auth_tables(c); return c
def _local_needs_admin():
    c=_local_auth_conn()
    try: return c.execute('SELECT COUNT(*) FROM app_users').fetchone()[0]==0
    finally: c.close()
def _local_setup(user,pw,loc):
    c=_local_auth_conn()
    try:
        if c.execute('SELECT COUNT(*) FROM app_users').fetchone()[0]>0: raise ValueError('Admin already exists.')
        c.execute("INSERT INTO app_users(username,pw_hash,role,location,allowed_tabs,active,created_at) VALUES(?,?,?,?,?,1,?)",(user,_hash_pw(pw),'ADMIN',loc,'',_now_s())); c.commit()
    finally: c.close()
def _local_login(user,pw,device):
    c=_local_auth_conn()
    try:
        row=c.execute('SELECT id,username,pw_hash,role,location,allowed_tabs,active FROM app_users WHERE username=?',(user,)).fetchone()
        ok=bool(row and row[6] and _check_pw(pw,row[2]))
        c.execute('INSERT INTO login_log(dt,username,location,device,result) VALUES(?,?,?,?,?)',(_now_s(),user,row[4] if row else '',device,'OK' if ok else ('DISABLED' if row and not row[6] else 'FAILED')))
        if ok: c.execute('UPDATE app_users SET last_login=? WHERE id=?',(_now_s(),row[0]))
        c.commit()
        if not ok:
            raise ValueError('This account is disabled. Ask the Admin.' if row and not row[6] else 'Wrong username or password.')
        return {'user':row[1],'role':row[3],'location':row[4] or '','allowed_tabs':row[5] or ''}
    finally: c.close()
def _local_change_password(user,old,new):
    c=_local_auth_conn()
    try:
        row=c.execute('SELECT pw_hash FROM app_users WHERE username=?',(user,)).fetchone()
        if not row or not _check_pw(old,row[0]): raise ValueError('Old password is wrong.')
        c.execute('UPDATE app_users SET pw_hash=? WHERE username=?',(_hash_pw(new),user)); c.commit()
    finally: c.close()

# ---------- HTTP client for server mode ----------
_DB_VERSION=[0]
class _Http:
    def __init__(self,url):
        u=urllib.parse.urlparse(url if '://' in url else 'http://'+url)
        self.host=u.hostname; self.https=(u.scheme=='https'); self.port=u.port or (443 if self.https else 80)
        self.base=u.path.rstrip('/'); self.lock=threading.RLock(); self.c=None
    def _conn(self):
        if self.c is None:
            cls=http.client.HTTPSConnection if self.https else http.client.HTTPConnection
            self.c=cls(self.host,self.port,timeout=(60 if str(self.host) in ('127.0.0.1','localhost') else 30))
        return self.c
    def post(self,path,payload,retry_ok=False):
        body=json.dumps(payload).encode('utf-8')
        with self.lock:
            for attempt in (0,1):
                try:
                    c=self._conn(); c.request('POST',self.base+path,body,{'Content-Type':'application/json'})
                    r=c.getresponse(); data=r.read(); break
                except (OSError,http.client.HTTPException) as e:
                    try: self.c.close()
                    except Exception: pass
                    self.c=None
                    if attempt==0 and retry_ok: continue
                    raise ConnectionError(f'Cannot reach server {self.host}:{self.port} ({e})')
        try: return json.loads(data.decode('utf-8'))
        except Exception: raise ConnectionError('Server sent an invalid reply.')
_HTTP=_Http(SERVER_URL) if REMOTE_MODE else None

def _server_call(path,payload):
    res=_HTTP.post(path,payload)
    if isinstance(res,dict) and res.get('error'):
        raise ValueError(res['error'].get('msg') if isinstance(res['error'],dict) else str(res['error']))
    return res

class _RemoteCursor:
    def __init__(self,conn):
        self.conn=conn; self.rows=[]; self._pos=0; self.lastrowid=None; self.rowcount=-1; self.description=None
    def execute(self,sql,params=()):
        ro=sql.lstrip()[:6].upper() in ('SELECT','PRAGMA')
        if not ro: _DB_VERSION[0]+=1
        res=self.conn._http.post('/sql',{'token':self.conn.token,'sql':sql,'params':list(params or ())},retry_ok=ro)
        err=res.get('error') if isinstance(res,dict) else None
        if err:
            exc=getattr(sqlite3,str(err.get('type','Error')),sqlite3.Error)
            if not (isinstance(exc,type) and issubclass(exc,Exception)): exc=sqlite3.Error
            raise exc(err.get('msg','server error'))
        self.rows=[tuple(r) for r in res.get('rows',[])]; self._pos=0
        self.lastrowid=res.get('lastrowid'); self.rowcount=res.get('rowcount',-1)
        self.description=[(c,None,None,None,None,None,None) for c in res.get('cols',[])] or None
        return self
    def fetchone(self):
        if self._pos>=len(self.rows): return None
        r=self.rows[self._pos]; self._pos+=1; return r
    def fetchall(self):
        r=self.rows[self._pos:]; self._pos=len(self.rows); return r
    def fetchmany(self,n=1):
        r=self.rows[self._pos:self._pos+n]; self._pos+=len(r); return r
    def __iter__(self): return iter(self.fetchall())
    def close(self): pass

class RemoteConnection:
    """Looks like a sqlite3 connection, but every statement is run on the central server."""
    def __init__(self,http_client,token): self._http=http_client; self.token=token
    def execute(self,sql,params=()): return _RemoteCursor(self).execute(sql,params)
    def cursor(self): return _RemoteCursor(self)
    def _simple(self,path):
        res=self._http.post(path,{'token':self.token})
        if isinstance(res,dict) and res.get('error'): raise sqlite3.OperationalError(res['error'].get('msg','server error'))
    def commit(self): _DB_VERSION[0]+=1; self._simple('/commit')
    def rollback(self): _DB_VERSION[0]+=1; self._simple('/rollback')
    def backup(self,target): raise RuntimeError('The server keeps its own daily backups.')
    def close(self):
        try: self._simple('/logout')
        except Exception: pass

# ---------- login window ----------
def run_login():
    try:
        needs_admin=_server_call('/status',{})['needs_admin'] if REMOTE_MODE else _local_needs_admin()
    except Exception as ex:
        r=tk.Tk(); r.withdraw()
        messagebox.showerror('Cannot start',f'Could not reach the server:\n{SERVER_URL}\n\n{ex}\n\nCheck: server PC is ON, RUN_SERVER.bat is running, firewall allows the port, server.cfg address is correct.')
        sys.exit(1)
    device=socket.gethostname()
    win=tk.Tk(); win.title('Central Store - Login'); win.configure(bg='#eef3f8'); win.resizable(False,False)
    try:
        win.update_idletasks(); w,h=420,(420 if needs_admin else 330)+(60 if SERVER_CFG_PROBLEM else 0)
        win.geometry(f'{w}x{h}+{(win.winfo_screenwidth()-w)//2}+{(win.winfo_screenheight()-h)//3}')
    except Exception: pass
    tk.Label(win,text='INVENTORY SOFTWARE',font=('Segoe UI',16,'bold'),bg='#123047',fg='white').pack(fill='x',ipady=12)
    sub=('Server: '+SERVER_URL) if REMOTE_MODE else 'Local database (this PC)'
    tk.Label(win,text=sub,font=('Segoe UI',9),bg='#eef3f8',fg='#526477').pack(pady=(8,0))
    if SERVER_CFG_PROBLEM: tk.Label(win,text=SERVER_CFG_PROBLEM,font=('Segoe UI',9,'bold'),bg='#eef3f8',fg='#b91c1c',wraplength=380,justify='left').pack(pady=(4,0))
    if needs_admin:
        tk.Label(win,text='FIRST TIME SETUP - create the Main Admin login',font=('Segoe UI',10,'bold'),bg='#eef3f8',fg='#b45309').pack(pady=(6,4))
    body=tk.Frame(win,bg='#eef3f8'); body.pack(padx=24,pady=8,fill='x')
    ents={}
    fields=[('user','Username',''),('pw','Password','*')]
    if needs_admin: fields+= [('pw2','Confirm Password','*'),('loc','Location (e.g. Main Kitchen)','')]
    for i,(k,l,sh) in enumerate(fields):
        tk.Label(body,text=l,bg='#eef3f8',anchor='w',font=('Segoe UI',10)).grid(row=i,column=0,sticky='w',pady=5)
        e=tk.Entry(body,width=26,show=sh,font=('Segoe UI',10)); e.grid(row=i,column=1,pady=5,padx=(10,0)); ents[k]=e
    msg=tk.Label(win,text='',bg='#eef3f8',fg='#b91c1c',font=('Segoe UI',9),wraplength=380); msg.pack()
    def go(event=None):
        u=ents['user'].get().strip(); p=ents['pw'].get()
        if not u or not p: msg.config(text='Enter username and password.'); return
        try:
            if needs_admin:
                if len(p)<6: msg.config(text='Password must be at least 6 characters.'); return
                if p!=ents['pw2'].get(): msg.config(text='Passwords do not match.'); return
                loc=ents['loc'].get().strip()
                if REMOTE_MODE: _server_call('/setup',{'username':u,'password':p,'location':loc})
                else: _local_setup(u,p,loc)
            if REMOTE_MODE:
                res=_server_call('/login',{'username':u,'password':p,'device':device})
                SESSION.update({'user':res['user'],'role':res['role'],'location':res.get('location',''),'allowed_tabs':res.get('allowed_tabs',''),'token':res['token']})
            else:
                SESSION.update(_local_login(u,p,device))
            win.destroy()
        except ValueError as ex: msg.config(text=str(ex))
        except Exception as ex: msg.config(text='Error: '+str(ex))
    tk.Button(win,text=('CREATE ADMIN & LOGIN' if needs_admin else 'LOGIN'),command=go,font=('Segoe UI',10,'bold'),bg='#059669',fg='white',activebackground='#047857',activeforeground='white',bd=0,padx=22,pady=8).pack(pady=8)
    win.bind('<Return>',go); ents['user'].focus_set()
    win.mainloop()
    if not SESSION['user']: sys.exit(0)


# ======================= V5 helpers: admin approval + fast read mode =======================
def admin_approval(action,detail=''):
    """Non-ADMIN users must get an ADMIN's username + password before changing / deleting saved data. True = allowed."""
    if str(SESSION.get('role','')).upper()=='ADMIN': return True
    result=[False]; tries=[0]
    win=tk.Toplevel(root); win.title('Admin approval required'); win.transient(root); win.resizable(False,False)
    tk.Label(win,text='ADMIN APPROVAL REQUIRED',font=('Segoe UI',12,'bold'),fg='#b91c1c').pack(padx=22,pady=(14,2))
    tk.Label(win,text=f'You ({SESSION.get("user","")}) want to: {action}',wraplength=380,justify='left').pack(padx=22,pady=2)
    if detail: tk.Label(win,text=detail,wraplength=380,fg='#555555').pack(padx=22)
    tk.Label(win,text='An Admin must enter his username and password to allow this:').pack(padx=22,pady=(8,2))
    fr=tk.Frame(win); fr.pack(padx=22,pady=4)
    tk.Label(fr,text='Admin username').grid(row=0,column=0,sticky='e',padx=4,pady=3); eu=tk.Entry(fr,width=24); eu.grid(row=0,column=1)
    tk.Label(fr,text='Admin password').grid(row=1,column=0,sticky='e',padx=4,pady=3); ep=tk.Entry(fr,width=24,show='*'); ep.grid(row=1,column=1)
    msg=tk.Label(win,text='',fg='#b91c1c',wraplength=380); msg.pack()
    def approve(_=None):
        u=eu.get().strip(); p=ep.get()
        if not u or not p:
            msg.config(text='Enter admin username and password.'); return
        tries[0]+=1
        try:
            dev='APPROVAL for '+str(SESSION.get('user',''))
            res=_server_call('/login',{'username':u,'password':p,'device':dev}) if REMOTE_MODE else _local_login(u,p,dev)
            role=str(res.get('role','')).upper()
        except Exception as ex:
            msg.config(text=str(ex)); ep.delete(0,'end')
            if tries[0]>=3: win.destroy()
            return
        if role!='ADMIN':
            msg.config(text='This user is not an Admin.'); ep.delete(0,'end')
            if tries[0]>=3: win.destroy()
            return
        try:
            conn.execute('INSERT INTO approval_log(dt,user,approved_by,action,detail) VALUES(?,?,?,?,?)',(_now_s(),SESSION.get('user',''),u,action,detail)); conn.commit()
        except Exception: pass
        result[0]=True; win.destroy()
    bf=tk.Frame(win); bf.pack(pady=(4,14))
    tk.Button(bf,text='APPROVE',command=approve,bg='#059669',fg='white',font=('Segoe UI',10,'bold'),padx=14).pack(side='left',padx=6)
    tk.Button(bf,text='CANCEL',command=win.destroy,bg='#6b7280',fg='white',font=('Segoe UI',10,'bold'),padx=14).pack(side='left',padx=6)
    win.bind('<Return>',approve); win.protocol('WM_DELETE_WINDOW',win.destroy)
    try:
        win.update_idletasks(); x=root.winfo_rootx()+max(40,(root.winfo_width()-win.winfo_width())//2); y=root.winfo_rooty()+120; win.geometry(f'+{x}+{y}')
    except Exception: pass
    win.grab_set(); eu.focus_set(); root.wait_window(win)
    return result[0]

def _needs_admin(label):
    def deco(fn):
        def wrapper(*a,**k):
            if not admin_approval(label): return
            return fn(*a,**k)
        wrapper.__name__=fn.__name__; wrapper.__doc__=fn.__doc__
        return wrapper
    return deco

class _FastRead:
    """Server mode: every SQL statement is an HTTP call, so per-item reports (hundreds of items x many queries) are slow.
    This copies the tables ONCE into an in-memory SQLite and runs the (read-only) code against it.
    The copy is re-used for a few seconds while nothing changed (one cheap check), so tab switching stays fast."""
    busy=False; cache=None; cache_key=None; cache_t=0.0
    SKIP=('app_users','login_log','mobile_reports','approval_log')
    def __init__(self,reuse=True): self.reuse=reuse
    def __enter__(self):
        global conn
        self._active=False; self._old=conn; self._own=False
        if not REMOTE_MODE or _FastRead.busy: return self
        mem=None
        try:
            try: dv=self._old.execute('PRAGMA data_version').fetchone()[0]
            except Exception: dv=None
            key=(_DB_VERSION[0],dv)
            if self.reuse and _FastRead.cache is not None and _FastRead.cache_key==key and (_time_mod.time()-_FastRead.cache_t)<15:
                conn=_FastRead.cache; self._mem=_FastRead.cache; self._active=True; _FastRead.busy=True
                return self
            if _FastRead.cache is not None:
                try: _FastRead.cache.close()
                except Exception: pass
                _FastRead.cache=None
            mem=sqlite3.connect(':memory:')
            for name,sql in self._old.execute("SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchall():
                if name in self.SKIP or not sql: continue
                mem.execute(sql)
                rows=self._old.execute(f'SELECT * FROM "{name}"').fetchall()
                if rows: mem.executemany(f'INSERT INTO "{name}" VALUES ({",".join("?"*len(rows[0]))})',[tuple(r) for r in rows])
            mem.commit(); conn=mem; self._mem=mem; self._active=True; _FastRead.busy=True
            if self.reuse: _FastRead.cache=mem; _FastRead.cache_key=key; _FastRead.cache_t=_time_mod.time()
            else: self._own=True
        except Exception as ex:
            print('Fast read snapshot failed - using normal mode:',ex)
            conn=self._old
            try:
                if mem is not None: mem.close()
            except Exception: pass
            _FastRead.cache=None
        return self
    def __exit__(self,*a):
        global conn
        if self._active:
            conn=self._old; _FastRead.busy=False
            if self._own:
                try: self._mem.close()
                except Exception: pass
        return False

def _fast_read(fn):
    def wrapper(*a,**k):
        with _FastRead(): return fn(*a,**k)
    wrapper.__name__=fn.__name__; wrapper.__doc__=fn.__doc__
    return wrapper

def _heal_missing_items():
    """Items that exist in Opening Stock / Purchases but not in Item Master get a master row, so Current Stock shows them."""
    try:
        have={str(r[0]).strip().upper() for r in conn.execute('SELECT name FROM items')}
        add={}
        for r in conn.execute("SELECT item,COALESCE(brand,''),COALESCE(category,''),COALESCE(pack_size,''),COALESCE(pack_qty,1),COALESCE(pack_capacity_uom,''),COALESCE(NULLIF(uom,''),unit,''),COALESCE(gst,0) FROM opening_stock ORDER BY id DESC"):
            k=str(r[0]).strip().upper()
            if k and k not in have and k not in add: add[k]=r
        for r in conn.execute("SELECT item,COALESCE(brand,''),COALESCE(category,''),COALESCE(pack_size,''),COALESCE(pack_qty,1),COALESCE(pack_capacity_uom,''),COALESCE(uom,''),COALESCE(gst,0) FROM purchases ORDER BY id DESC"):
            k=str(r[0]).strip().upper()
            if k and k not in have and k not in add: add[k]=r
        n=0
        for k,r in add.items():
            try:
                u=str(r[6] or r[5] or '').upper()
                conn.execute("INSERT INTO items(name,department,category,unit,brand,pack_size,pack_capacity_uom,uom,gst,min_stock,min_stock_unit,pack_qty) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",(str(r[0]).strip(),'',r[2] or 'UNCATEGORIZED',u,r[1],r[3],str(r[5] or u).upper(),u,r[7],0,u,r[4]))
                n+=1
            except Exception as ex: print('Heal item failed:',r[0],ex)
        if n: conn.commit(); print(f'Item Master: created {n} missing item(s) from Opening Stock / Purchases')
        return n
    except Exception as ex:
        print('Heal missing items:',ex)
        try: conn.rollback()
        except Exception: pass
        return 0

def _ac_base_names(cb):
    names=globals().get('_autocomplete_names_cache') or []
    try:
        fn=getattr(cb,'_allowed_names_fn',None); allowed=fn() if fn else None
    except Exception: allowed=None
    return names if allowed is None else [x for x in names if x in allowed]

_FIFO_FP=[None]
def _fifo_fingerprint():
    qs=("SELECT COUNT(*),COALESCE(MAX(id),0),COALESCE(SUM(issue_qty_base),0),COALESCE(SUM(CAST(strftime('%s',substr(dt,1,10)) AS INTEGER)),0),COALESCE(SUM(CASE WHEN COALESCE(issue_cost,0)<=0 THEN 1 ELSE 0 END),0) FROM issues",
        "SELECT COUNT(*),COALESCE(MAX(id),0),COALESCE(SUM(qty),0),COALESCE(SUM(pack_qty),0),COALESCE(SUM(rate),0),COALESCE(SUM(CAST(strftime('%s',substr(dt,1,10)) AS INTEGER)),0),COALESCE(SUM(LENGTH(COALESCE(uom,'')||COALESCE(pack_size,'')||COALESCE(pack_capacity_uom,''))),0) FROM purchases",
        "SELECT COUNT(*),COALESCE(MAX(id),0),COALESCE(SUM(qty),0),COALESCE(SUM(pack_qty),0),COALESCE(SUM(rate),0),COALESCE(SUM(CAST(strftime('%s',substr(dt,1,10)) AS INTEGER)),0),COALESCE(SUM(LENGTH(COALESCE(uom,'')||COALESCE(pack_size,'')||COALESCE(pack_capacity_uom,''))),0) FROM opening_stock",
        "SELECT COUNT(*),COALESCE(MAX(id),0),COALESCE(SUM(qty),0) FROM wastage",
        "SELECT COUNT(*),COALESCE(SUM(pack_qty),0),COALESCE(SUM(LENGTH(COALESCE(uom,'')||COALESCE(pack_size,'')||COALESCE(pack_capacity_uom,''))),0) FROM items")
    return json.dumps([list(conn.execute(q).fetchone()) for q in qs],default=str)

def _ensure_fifo_fresh():
    """Re-run the FIFO repair only when issues / purchases / opening stock / wastage / item units really changed.
    The last fingerprint is stored in the database, so a normal app start does NOT rebuild everything."""
    try:
        fp=_fifo_fingerprint()
        if _FIFO_FP[0] is None:
            try:
                conn.execute("CREATE TABLE IF NOT EXISTS fifo_state(k TEXT PRIMARY KEY,v TEXT)")
                r=conn.execute("SELECT v FROM fifo_state WHERE k='fp'").fetchone(); _FIFO_FP[0]=(r[0] if r else '')
            except Exception: _FIFO_FP[0]=''
        if fp!=_FIFO_FP[0]:
            rebuild_fifo(); conn.commit()
            fp2=_fifo_fingerprint(); _FIFO_FP[0]=fp2
            try: conn.execute("INSERT OR REPLACE INTO fifo_state(k,v) VALUES('fp',?)",(fp2,)); conn.commit()
            except Exception: pass
    except Exception as ex: print('FIFO freshness check:',ex)

def _opening_changed(*names):
    """Opening stock was added / edited / deleted -> recompute FIFO cost of the affected items."""
    try:
        for nm in sorted({str(n) for n in names if n}): rebuild_fifo(nm)
        rebuild_department_stock_lots(); conn.commit()
    except Exception as ex: print('Opening stock rebuild:',ex)


def db():
    # Local SQLite database: normal journaling/locking is safe on this PC.
    c=RemoteConnection(_HTTP,SESSION['token']) if REMOTE_MODE else sqlite3.connect(DB, timeout=30)
    c.execute('PRAGMA foreign_keys=ON')
    c.execute('PRAGMA busy_timeout=30000')
    try: c.execute('PRAGMA journal_mode=DELETE')
    except Exception: pass
    c.execute('PRAGMA foreign_keys=ON')
    c.execute("CREATE TABLE IF NOT EXISTS departments(id INTEGER PRIMARY KEY,name TEXT UNIQUE)")
    c.execute("CREATE TABLE IF NOT EXISTS categories(id INTEGER PRIMARY KEY,name TEXT UNIQUE)")
    c.execute("CREATE TABLE IF NOT EXISTS items(id INTEGER PRIMARY KEY,name TEXT UNIQUE,department TEXT,category TEXT,unit TEXT,brand TEXT DEFAULT '',pack_size TEXT DEFAULT '',pack_capacity_uom TEXT DEFAULT '',uom TEXT DEFAULT '',gst REAL DEFAULT 0,min_stock REAL DEFAULT 0,min_stock_unit TEXT DEFAULT '')")
    c.execute("CREATE TABLE IF NOT EXISTS item_vendors(id INTEGER PRIMARY KEY,item TEXT NOT NULL,vendor TEXT NOT NULL,brand TEXT DEFAULT '',variation TEXT DEFAULT '',vendor_item_code TEXT DEFAULT '',pack_type TEXT DEFAULT '',pack_size REAL DEFAULT 1,pack_size_uom TEXT DEFAULT '',notes TEXT DEFAULT '',UNIQUE(item,vendor,variation))")
    c.execute("CREATE TABLE IF NOT EXISTS suppliers(id INTEGER PRIMARY KEY,name TEXT UNIQUE,phone TEXT,opening_balance REAL DEFAULT 0)")
    c.execute("CREATE TABLE IF NOT EXISTS vendor_categories(vendor TEXT NOT NULL,category TEXT NOT NULL,UNIQUE(vendor,category))")
    c.execute("CREATE TABLE IF NOT EXISTS vendor_transactions(id INTEGER PRIMARY KEY,dt TEXT,vendor TEXT,type TEXT,reference TEXT,amount REAL DEFAULT 0,note TEXT)")
    c.execute("CREATE TABLE IF NOT EXISTS app_settings(key TEXT PRIMARY KEY,value TEXT)")
    c.execute("CREATE TABLE IF NOT EXISTS stock_baselines(item TEXT PRIMARY KEY, baseline_dt TEXT NOT NULL, opening_cutoff_id INTEGER DEFAULT 0, purchase_cutoff_id INTEGER DEFAULT 0, issue_cutoff_id INTEGER DEFAULT 0, wastage_cutoff_id INTEGER DEFAULT 0)")
    for _col in ("opening_cutoff_id","purchase_cutoff_id","issue_cutoff_id","wastage_cutoff_id"):
        try: c.execute(f"ALTER TABLE stock_baselines ADD COLUMN {_col} INTEGER DEFAULT 0")
        except Exception: pass
    c.execute("INSERT OR IGNORE INTO app_settings(key,value) VALUES('restaurant_name','RESTAURANT INVENTORY')")
    c.execute("CREATE TABLE IF NOT EXISTS purchases(id INTEGER PRIMARY KEY,dt TEXT,supplier TEXT,invoice TEXT,item TEXT,brand TEXT DEFAULT '',category TEXT,pack_size TEXT DEFAULT '',pack_qty REAL DEFAULT 1,pack_capacity_uom TEXT DEFAULT '',uom TEXT DEFAULT '',qty REAL,rate REAL,gst REAL,expiry_date TEXT,purchase_type TEXT DEFAULT 'CREDIT',purchase_department TEXT DEFAULT '',direct_issue TEXT DEFAULT 'NO')")
    c.execute("CREATE TABLE IF NOT EXISTS purchase_invoice_charges(id INTEGER PRIMARY KEY,dt TEXT,supplier TEXT,invoice TEXT,discount_type TEXT DEFAULT 'AMOUNT',discount_value REAL DEFAULT 0,discount_amount REAL DEFAULT 0,transport REAL DEFAULT 0,transport_gst REAL DEFAULT 0,round_off REAL DEFAULT 0,total REAL DEFAULT 0,UNIQUE(dt,supplier,invoice))")
    c.execute("CREATE TABLE IF NOT EXISTS po_headers(id INTEGER PRIMARY KEY,po_no TEXT UNIQUE,dt TEXT,supplier TEXT,expected_date TEXT,status TEXT DEFAULT 'OPEN',notes TEXT DEFAULT '')")
    c.execute("CREATE TABLE IF NOT EXISTS po_lines(id INTEGER PRIMARY KEY,po_id INTEGER,item TEXT,category TEXT,pack_size TEXT DEFAULT '',pack_qty REAL DEFAULT 1,uom TEXT DEFAULT '',qty REAL,rate REAL,gst REAL DEFAULT 0,amount REAL DEFAULT 0,FOREIGN KEY(po_id) REFERENCES po_headers(id) ON DELETE CASCADE)")
    c.execute("CREATE TABLE IF NOT EXISTS issues(id INTEGER PRIMARY KEY,dt TEXT,department TEXT,item TEXT,brand TEXT DEFAULT '',qty REAL,unit TEXT,pack_size TEXT DEFAULT '',pack_qty REAL DEFAULT 1,uom TEXT DEFAULT '',issue_uom TEXT DEFAULT '',issue_qty_base REAL DEFAULT 0,note TEXT,price_breakup TEXT DEFAULT '',issue_cost REAL DEFAULT 0,avg_rate REAL DEFAULT 0)")
    c.execute("CREATE TABLE IF NOT EXISTS issue_allocations(id INTEGER PRIMARY KEY,issue_id INTEGER,source_type TEXT,source_id INTEGER,qty REAL,rate REAL,FOREIGN KEY(issue_id) REFERENCES issues(id) ON DELETE CASCADE)")
    c.execute("CREATE TABLE IF NOT EXISTS wastage(id INTEGER PRIMARY KEY,dt TEXT,item TEXT,qty REAL,unit TEXT,reason TEXT,amount REAL DEFAULT 0)")
    c.execute("CREATE TABLE IF NOT EXISTS opening_stock(id INTEGER PRIMARY KEY,dt TEXT,item TEXT,brand TEXT DEFAULT '',qty REAL,unit TEXT,pack_qty REAL DEFAULT 1,pack_capacity_uom TEXT DEFAULT '',rate REAL DEFAULT 0,expiry_date TEXT)")
    # Recipe + department stock + sales costing module (data-safe additions)
    c.execute("CREATE TABLE IF NOT EXISTS recipes(id INTEGER PRIMARY KEY,name TEXT UNIQUE,department TEXT,selling_price REAL DEFAULT 0)")
    c.execute("CREATE TABLE IF NOT EXISTS recipe_lines(id INTEGER PRIMARY KEY,recipe_id INTEGER,item TEXT,qty REAL,uom TEXT,FOREIGN KEY(recipe_id) REFERENCES recipes(id) ON DELETE CASCADE)")
    c.execute("CREATE TABLE IF NOT EXISTS department_stock_lots(id INTEGER PRIMARY KEY,issue_id INTEGER,department TEXT,item TEXT,dt TEXT,qty_base REAL,rate REAL,remaining_base REAL,source_type TEXT DEFAULT 'ISSUE',source_id INTEGER)")
    c.execute("CREATE TABLE IF NOT EXISTS sales(id INTEGER PRIMARY KEY,dt TEXT,department TEXT,recipe TEXT,qty REAL,sale_price REAL,total_sales REAL,total_cost REAL,gross_margin REAL)")
    c.execute("CREATE TABLE IF NOT EXISTS sales_allocations(id INTEGER PRIMARY KEY,sale_id INTEGER,lot_id INTEGER,item TEXT,qty_base REAL,rate REAL,cost REAL,FOREIGN KEY(sale_id) REFERENCES sales(id) ON DELETE CASCADE,FOREIGN KEY(lot_id) REFERENCES department_stock_lots(id))")
    
    # Safe upgrades for databases created by earlier versions
    for table,col in [('suppliers','opening_balance'),('purchases','purchase_type'),('items','brand'),('items','pack_size'),('items','uom'),('items','pack_qty'),('items','pack_capacity_uom'),('purchases','pack_size'),('purchases','pack_qty'),('purchases','pack_capacity_uom'),('purchases','uom'),('purchases','expiry_date'),('opening_stock','category'),('opening_stock','brand'),('opening_stock','pack_size'),('opening_stock','pack_qty'),('opening_stock','pack_capacity_uom'),('opening_stock','uom'),('opening_stock','unit'),('opening_stock','expiry_date'),('opening_stock','gst'),('issues','pack_size'),('issues','pack_qty'),('issues','uom'),('issues','issue_uom'),('issues','issue_qty_base'),('issues','price_breakup'),('issues','issue_cost'),('issues','avg_rate'),('wastage','amount'),('items','min_stock_unit'),('purchases','purchase_department'),('purchases','direct_issue'),('purchases','grn_no'),('purchases','brand'),('issues','brand')]:
        try: c.execute(f'ALTER TABLE {table} ADD COLUMN {col} TEXT')
        except sqlite3.OperationalError: pass
    try: c.execute('ALTER TABLE purchase_invoice_charges ADD COLUMN discount_gst REAL')
    except sqlite3.OperationalError: pass
    # V5: Issue No (like GRN) for every stock-out slip
    try: c.execute('ALTER TABLE issues ADD COLUMN issue_no TEXT')
    except sqlite3.OperationalError: pass
    # V5: vendor opening balance has an 'as on' date
    try: c.execute("ALTER TABLE suppliers ADD COLUMN opening_date TEXT DEFAULT ''")
    except sqlite3.OperationalError: pass
    # V5: sub-recipes + expenses (for Profit & Loss)
    for _sq in ("ALTER TABLE recipes ADD COLUMN recipe_type TEXT DEFAULT 'MENU'","ALTER TABLE recipes ADD COLUMN yield_qty REAL DEFAULT 0","ALTER TABLE recipes ADD COLUMN yield_uom TEXT DEFAULT ''","ALTER TABLE recipe_lines ADD COLUMN line_type TEXT DEFAULT 'ITEM'"):
        try: c.execute(_sq)
        except sqlite3.OperationalError: pass
    c.execute("CREATE TABLE IF NOT EXISTS dispatches(id INTEGER PRIMARY KEY,dispatch_no TEXT UNIQUE,dt TEXT,dispatch_time TEXT DEFAULT '',store TEXT DEFAULT '',vehicle_no TEXT DEFAULT '',driver TEXT DEFAULT '',driver_phone TEXT DEFAULT '',remarks TEXT DEFAULT '',status TEXT DEFAULT 'DISPATCHED',received_at TEXT DEFAULT '',received_by TEXT DEFAULT '',received_note TEXT DEFAULT '',created_by TEXT DEFAULT '')")
    c.execute("CREATE TABLE IF NOT EXISTS invoice_photos(id INTEGER PRIMARY KEY,dt TEXT,vendor TEXT DEFAULT '',invoice TEXT DEFAULT '',grn_no TEXT DEFAULT '',note TEXT DEFAULT '',filename TEXT,thumb TEXT DEFAULT '',orig_name TEXT DEFAULT '',uploaded_by TEXT DEFAULT '',uploaded_at TEXT DEFAULT '',source TEXT DEFAULT 'WEB')")
    c.execute("CREATE TABLE IF NOT EXISTS approval_log(id INTEGER PRIMARY KEY,dt TEXT,user TEXT,approved_by TEXT,action TEXT,detail TEXT DEFAULT '')")
    c.execute("CREATE TABLE IF NOT EXISTS expenses(id INTEGER PRIMARY KEY,dt TEXT,category TEXT,department TEXT DEFAULT '',description TEXT DEFAULT '',amount REAL DEFAULT 0)")
    # V4: payment details for CASH purchases (CASH / UPI / NET BANKING + reference)
    for _pc in ('pay_mode','pay_ref','pay_note'):
        try: c.execute(f'ALTER TABLE purchase_invoice_charges ADD COLUMN {_pc} TEXT')
        except sqlite3.OperationalError: pass
    try:
        c.execute("UPDATE items SET uom=COALESCE(NULLIF(uom,''),unit) WHERE COALESCE(uom,'')=''")
        c.execute("UPDATE issues SET uom=COALESCE(NULLIF(uom,''),unit) WHERE COALESCE(uom,'')=''")
        c.execute("UPDATE purchases SET uom=COALESCE(NULLIF(uom,''),(SELECT uom FROM items WHERE items.name=purchases.item)) WHERE COALESCE(uom,'')=''")
        c.execute("UPDATE items SET pack_capacity_uom=COALESCE(NULLIF(pack_capacity_uom,''),NULLIF(uom,''),unit) WHERE COALESCE(pack_capacity_uom,'')=''")
        c.execute("UPDATE purchases SET pack_capacity_uom=COALESCE(NULLIF(pack_capacity_uom,''),(SELECT COALESCE(NULLIF(pack_capacity_uom,''),NULLIF(uom,''),unit) FROM items WHERE items.name=purchases.item)) WHERE COALESCE(pack_capacity_uom,'')=''")
        c.execute("UPDATE opening_stock SET pack_capacity_uom=COALESCE(NULLIF(pack_capacity_uom,''),NULLIF(uom,''),unit) WHERE COALESCE(pack_capacity_uom,'')=''")
        c.execute("UPDATE opening_stock SET unit=COALESCE(NULLIF(unit,''),NULLIF(uom,''),pack_capacity_uom,'NOS') WHERE COALESCE(unit,'')=''")
    except sqlite3.OperationalError: pass
    try:
        c.execute("UPDATE items SET pack_qty=1 WHERE pack_qty IS NULL OR CAST(pack_qty AS REAL)<=0")
        c.execute("UPDATE purchases SET pack_qty=COALESCE((SELECT pack_qty FROM items WHERE items.name=purchases.item),1) WHERE pack_qty IS NULL OR CAST(pack_qty AS REAL)<=0")
        c.execute("UPDATE issues SET issue_uom=COALESCE(NULLIF(issue_uom,''),COALESCE(NULLIF(uom,''),unit)) WHERE COALESCE(issue_uom,'')=''")
        c.execute("UPDATE issues SET pack_qty=COALESCE((SELECT pack_qty FROM items WHERE items.name=issues.item),1) WHERE pack_qty IS NULL OR CAST(pack_qty AS REAL)<=0")
        # IMPORTANT: rebuild issue_qty_base from the actual entered Issue UOM.
        # Older versions multiplied every issue by pack capacity, even when the issue
        # was entered directly in the base UOM (e.g. 10 KG became 100 KG).
        rows=c.execute("SELECT id,item,qty,issue_uom FROM issues").fetchall()
        for iid,item,qty,iu in rows:
            info=c.execute("SELECT pack_size,COALESCE(pack_qty,1),COALESCE(NULLIF(uom,''),unit) FROM items WHERE name=?",(item,)).fetchone()
            if not info: continue
            pack,cap,base=info; cap=float(cap or 1); q=float(qty or 0); u=str(iu or '').upper(); b=str(base or '').upper(); p=str(pack or '').upper()
            if u==b: base_qty=q
            elif {u,b}=={'KG','G'}: base_qty=q*(1000.0 if u=='KG' else 0.001)
            elif {u,b}=={'LTR','ML'}: base_qty=q*(1000.0 if u=='LTR' else 0.001)
            elif u==p and p not in ('','LOOSE'):
                curow=c.execute("SELECT COALESCE(NULLIF(pack_capacity_uom,''),NULLIF(uom,''),unit) FROM items WHERE name=?",(item,)).fetchone()
                cu=str(curow[0] if curow else b).upper()
                mult=1000.0 if cu=='KG' and b=='G' else 0.001 if cu=='G' and b=='KG' else 1000.0 if cu=='LTR' and b=='ML' else 0.001 if cu=='ML' and b=='LTR' else 1.0
                base_qty=q*cap*mult
            else: base_qty=q
            c.execute("UPDATE issues SET issue_qty_base=?,pack_size=?,pack_qty=?,uom=? WHERE id=?",(base_qty,pack,cap,base,iid))
    except sqlite3.OperationalError: pass
    c.commit(); return c
run_login()
conn=db()

def _contract_tables(c):
    c.execute("CREATE TABLE IF NOT EXISTS mobile_reports(name TEXT PRIMARY KEY,rng TEXT,updated TEXT,cols TEXT,rows TEXT)")
    c.execute("CREATE TABLE IF NOT EXISTS vendor_contracts(id INTEGER PRIMARY KEY,vendor TEXT NOT NULL,item TEXT NOT NULL,rate REAL NOT NULL,valid_from TEXT DEFAULT '',valid_to TEXT DEFAULT '',active INTEGER DEFAULT 1,notes TEXT DEFAULT '')")
    for _sql in ("ALTER TABLE po_lines ADD COLUMN rate_source TEXT DEFAULT ''",
                 "ALTER TABLE po_headers ADD COLUMN wa_status TEXT DEFAULT ''",
                 "ALTER TABLE po_headers ADD COLUMN wa_msg_id TEXT DEFAULT ''",
                 "ALTER TABLE po_headers ADD COLUMN wa_sent_at TEXT DEFAULT ''"):
        try: c.execute(_sql)
        except Exception: pass          # column already exists
    c.commit()
_contract_tables(conn)

# Safe category de-duplication: merge obvious spelling variants without deleting
# item/purchase/opening-stock records. Category labels are updated in-place.
def _merge_duplicate_categories():
    aliases = {
        'VEGETABLE': 'VEGETABLES',
        'FRUITS': 'FRESH FRUITS',
        'FRUIT': 'FRESH FRUITS',
        'SEA FOOD': 'SEA FOODS',
        'JUICE S': 'JUICES',
        'SYPUS': 'SYRUPS',
        'DAIRYPRODUCTS': 'DAIRY PRODUCTS',
        'HERBS AND FLOWERS': 'HERBS & FLOWERS',
        'FROZEN & CHEESE': 'CHEESE AND FROZEN ITEMS',
        'CHEESE & FROZEN': 'CHEESE AND FROZEN ITEMS',
    }
    cur = conn.cursor()
    try:
        existing = {str(r[0]).strip().upper(): str(r[0]).strip() for r in cur.execute("SELECT name FROM categories")}
        for old, wanted in aliases.items():
            old_key, new_key = old.upper(), wanted.upper()
            old_name = existing.get(old_key)
            if not old_name or old_key == new_key:
                continue
            canonical = existing.get(new_key)
            if not canonical:
                cur.execute('UPDATE categories SET name=? WHERE name=?', (wanted, old_name))
                existing.pop(old_key, None); existing[new_key] = wanted
                continue
            for table in ('items','purchases','opening_stock','po_lines'):
                cols = {r[1] for r in cur.execute(f'PRAGMA table_info({table})')}
                if 'category' in cols:
                    # FIX: this SQL used to be inside a single-quoted f-string, which broke the '' and
                    # failed silently, so records kept the old label while the category row was deleted.
                    cur.execute(f"UPDATE {table} SET category=? WHERE UPPER(TRIM(COALESCE(category,'')))=?", (canonical, old_key))
            cur.execute('DELETE FROM categories WHERE name=?', (old_name,))
            existing.pop(old_key, None)
        conn.commit()
    except Exception:
        conn.rollback()

_merge_duplicate_categories()

def _cat_norm(value):
    return re.sub(r'[^a-z0-9]+',' ',str(value or '').lower()).strip()


# Audited item-to-category mapping built from the user's uploaded Item Master (201 unique items).
# These category corrections update labels only; quantities, rates, invoice numbers, and issues are not changed.
AUDITED_ITEM_CATEGORIES = {'2 3 plasto pack': 'PACKING MATERIALS',
 'a3 paper': 'STATIONERY',
 'a4 paper': 'STATIONERY',
 'aceto di uva rosso red grape vinegar': 'GROCERY',
 'adapter': 'HK MATERIALS',
 'all out ultra': 'HK MATERIALS',
 'almond': 'DRY FRUITS AND NUTS',
 'almond flour': 'DRY FRUITS AND NUTS',
 'alphonoso mango pulp': 'GROCERY',
 'amul gold milk': 'DAIRY PRODUCTS',
 'anapurna papad': 'GROCERY',
 'apricot seedless': 'DRY FRUITS AND NUTS',
 'baked beans': 'GROCERY',
 'baking powder': 'GROCERY',
 'baking soda': 'GROCERY',
 'balsamic vinegar': 'GROCERY',
 'bamboo shoots': 'GROCERY',
 'bay leaf': 'SPICES',
 'bbq sauce': 'GROCERY',
 'bioven ingredients': 'GROCERY',
 'black chana 1000gm': 'GROCERY',
 'black chana 2000gm': 'GROCERY',
 'black mustard': 'SPICES',
 'black olive sliced': 'GROCERY',
 'black pepper': 'SPICES',
 'black pitted olives': 'GROCERY',
 'black salt': 'GROCERY',
 'black urad dal': 'GROCERY',
 'bread crumbs': 'GROCERY',
 'buckwheat noodles shoba noodles': 'GROCERY',
 'butter paper': 'PACKING MATERIALS',
 'butterfly blue pea': 'HERBS & FLOWERS',
 'cajun seasononing powder': 'SPICES',
 'calculater': 'STATIONERY',
 'callabut drak chocalte': 'GROCERY',
 'caperberries': 'GROCERY',
 'capers': 'GROCERY',
 'cash vochour black': 'STATIONERY',
 'cash vochour green': 'STATIONERY',
 'cash vochour red': 'STATIONERY',
 'cashew': 'DRY FRUITS AND NUTS',
 'chana dal': 'GROCERY',
 'chana masala': 'SPICES',
 'chat masala': 'SPICES',
 'chiking vinegar': 'GROCERY',
 'chilli bean sacue': 'GROCERY',
 'chilli garlic sauce': 'GROCERY',
 'cinamon stick rolled': 'SPICES',
 'cloves': 'SPICES',
 'cocoa powder': 'GROCERY',
 'coconut milk': 'GROCERY',
 'coffee sugar damera': 'GROCERY',
 'coke can': 'BEVERAGES',
 'couscous': 'GROCERY',
 'cream cheese': 'CHEESE AND FROZEN ITEMS',
 'crystal salt': 'GROCERY',
 'dalda': 'OILS',
 'dark soy sauce': 'GROCERY',
 'dhaniya': 'SPICES',
 'dimsum flour': 'GROCERY',
 'dried amla': 'DRY FRUITS AND NUTS',
 'dry coconut': 'DRY FRUITS AND NUTS',
 'elder flower syrup': 'SYRUPS',
 'eraser': 'STATIONERY',
 'flour': 'GROCERY',
 'fresh cream': 'DAIRY PRODUCTS',
 'frie papad': 'GROCERY',
 'ghee': 'DAIRY PRODUCTS',
 'gherkin in sythetic vinegar': 'GROCERY',
 'glucose syrup': 'GROCERY',
 'glutinous rice flour': 'GROCERY',
 'golden curry': 'SPICES',
 'green cardamom': 'SPICES',
 'green pitted olives': 'GROCERY',
 'ground nut palli': 'DRY FRUITS AND NUTS',
 'guchi mushroom': 'VEGETABLES',
 'gundu mirchi': 'SPICES',
 'gundu pappu': 'GROCERY',
 'guntur mirchi': 'SPICES',
 'guva': 'JUICES',
 'highlighter': 'STATIONERY',
 'hoision sauce': 'GROCERY',
 'honey': 'GROCERY',
 'idly ravva': 'GROCERY',
 'isomalt': 'GROCERY',
 'italian gourmet oregano': 'SPICES',
 'jaggery': 'GROCERY',
 'jaggery powder': 'GROCERY',
 'japanese mayonnaise': 'GROCERY',
 'javithri': 'SPICES',
 'kaju 2 pcs': 'DRY FRUITS AND NUTS',
 'kashimiri chilli powder': 'SPICES',
 'kashmiri chilli': 'SPICES',
 'kasundi mustard sauce': 'GROCERY',
 'keer': 'GROCERY',
 'keora water 250ml': 'BEVERAGES',
 'keora water 500ml': 'BEVERAGES',
 'khas khas': 'SPICES',
 'kiss miss': 'DRY FRUITS AND NUTS',
 'kissmiss': 'DRY FRUITS AND NUTS',
 'lapsang souchong smoke black tea': 'BEVERAGES',
 'lasania pasta': 'GROCERY',
 'lectin powder': 'GROCERY',
 'light soy sauce': 'GROCERY',
 'lime seasoning powder': 'SPICES',
 'lpg adapter': 'HK MATERIALS',
 'madras curry powder': 'SPICES',
 'maidha': 'GROCERY',
 'marker black': 'STATIONERY',
 'marker red': 'STATIONERY',
 'marthi moga': 'SPICES',
 'meat ka masala': 'SPICES',
 'methulu': 'SPICES',
 'mirin vinegar': 'GROCERY',
 'mustard oil': 'OILS',
 'musterd oil': 'OILS',
 'nitro charges': 'HK MATERIALS',
 'non returnable gate pass': 'STATIONERY',
 'oraganic palm sugar': 'GROCERY',
 'paccheri pasta dececco': 'GROCERY',
 'pancake syrup': 'SYRUPS',
 'papad masala': 'SPICES',
 'paper punch': 'STATIONERY',
 'paprika powder': 'SPICES',
 'payments recipts normal': 'STATIONERY',
 'pencil': 'STATIONERY',
 'penne pasta': 'GROCERY',
 'pepper sauce': 'GROCERY',
 'peri water': 'BEVERAGES',
 'piri piri seasoning powder': 'SPICES',
 'pista 1000gm': 'DRY FRUITS AND NUTS',
 'pista 550gm': 'DRY FRUITS AND NUTS',
 'plum sauce': 'GROCERY',
 'red cherry': 'GROCERY',
 'red chilli powder': 'SPICES',
 'red dal': 'GROCERY',
 'red lotus': 'GROCERY',
 'red pen': 'STATIONERY',
 'red rajma': 'GROCERY',
 'refined sugar': 'GROCERY',
 'regirster books 200 pages': 'STATIONERY',
 'regirster books 500 pages': 'STATIONERY',
 'returnable gate pass': 'STATIONERY',
 'rice cooking seasoning vinegar': 'GROCERY',
 'rice crispies 2 3mm': 'GROCERY',
 'rice stick 5mm': 'GROCERY',
 'rice vinegar': 'GROCERY',
 'ricotta cheese': 'CHEESE AND FROZEN ITEMS',
 'roasted nori sheet': 'GROCERY',
 'rose petal': 'SPICES',
 'rose water 250ml': 'BEVERAGES',
 'rose water 500ml': 'BEVERAGES',
 'sake vinegar': 'GROCERY',
 'salad oil': 'OILS',
 'salt': 'GROCERY',
 'sangri': 'VEGETABLES',
 'shao hua cooking vinegar': 'GROCERY',
 'sharperner': 'STATIONERY',
 'soda': 'BEVERAGES',
 'soya chunks': 'GROCERY',
 'spaghati pasta': 'GROCERY',
 'spicy black bean sauce': 'GROCERY',
 'sprite': 'BEVERAGES',
 'sprite can': 'BEVERAGES',
 'sriracha hot chilli sauce': 'GROCERY',
 'staff rice': 'GROCERY',
 'staples 10 1 mm': 'STATIONERY',
 'staples 24 6 1m': 'STATIONERY',
 'star anise': 'SPICES',
 'stone flower': 'SPICES',
 'straw mushroom': 'VEGETABLES',
 'sugar': 'GROCERY',
 'sushi rice': 'GROCERY',
 'synthetic vinegar': 'GROCERY',
 'tamarind': 'GROCERY',
 'tea powder': 'BEVERAGES',
 'teriyaki sauce': 'GROCERY',
 'tfb flour': 'GROCERY',
 'tofu': 'GROCERY',
 'togarashi': 'SPICES',
 'tomato puree': 'GROCERY',
 'toor dal': 'GROCERY',
 'turmeric powder': 'SPICES',
 'udon noodle': 'GROCERY',
 'vanila flour flavour 2000': 'GROCERY',
 'vanilla powder': 'GROCERY',
 've tsin gourmet powder': 'SPICES',
 'veg broth powder': 'GROCERY',
 'veg gelatine': 'GROCERY',
 'vegetarian mock duck': 'GROCERY',
 'vinagre de jerez sherry vinegar': 'GROCERY',
 'wasabi': 'SPICES',
 'wasabi powder': 'SPICES',
 'waterchestunt': 'VEGETABLES',
 'watermelon seeds': 'DRY FRUITS AND NUTS',
 'wheat starch': 'GROCERY',
 'whislte': 'STATIONERY',
 'white board duster': 'STATIONERY',
 'white ink correction pen': 'STATIONERY',
 'white wine vinegar': 'GROCERY',
 'whole peeled tomato 2500gm': 'GROCERY',
 'whole peeled tomato 2650gm': 'GROCERY',
 'whole wheat': 'GROCERY',
 'worecester sauce l p sauce': 'GROCERY',
 'yellow bean sauce': 'GROCERY',
 'yellow mustard': 'SPICES'}
# Reference categories from Comprehensive_Hotel_Restaurant_Inventory_List.xlsx.
# Keep the two specialized non-food categories because the reference taxonomy has no exact equivalents.
REFERENCE_CATEGORY_MASTER = (
    'VEGETABLES', 'GROCERY', 'SPICES', 'FRESH FRUITS', 'BEVERAGES',
    'HK MATERIALS', 'PACKING MATERIALS', 'DRY FRUITS AND NUTS', 'SYRUPS',
    'CHEESE AND FROZEN ITEMS', 'OILS', 'CHICKEN',
    'STATIONERY', 'SEA FOODS', 'JUICES', 'MUTTON', 'EGGS', 'DAIRY PRODUCTS',
    'HERBS & FLOWERS'
)

CATEGORY_ALIASES = {
 'DRY FRUITS AND NUTS': ('dry fruits and nuts','dry fruits','dry fruit and nuts','nuts and seeds'),
 'DAIRYPRODUCTS': ('dairyproducts','dairy products','dairy'),
 'SAUCES AND CONDIMENTS': ('sauces and condiments','sauces','condiments'),
 'CANNED FOODS': ('canned foods','canned goods','tin foods'),
 'FROZEN & CHEESE': ('frozen cheese','frozen and cheese','frozen foods'),
 'FRUITS': ('fruits','fresh fruits'),
 'VEGETABLES': ('vegetables','fresh vegetables'),
 'BAKERY': ('bakery','baking ingredients','bakery products'),
 'EDIBLE OILS': ('edible oils','oils and fats','oil and fats'),
 'HERBS AND FLOWERS': ('herbs and flowers','herbal tea','tea and herbal infusions'),
 'PACKAGING AND DISPOSABLES': ('packaging and disposables','packaging materials','disposables'),
 'HOUSEKEEPING': ('housekeeping','cleaning supplies'),
}

def _resolve_audited_category(canonical, categories):
    aliases = CATEGORY_ALIASES.get(canonical, (canonical.lower(),))
    for cat in categories:
        cn = _cat_norm(cat)
        if cn in {_cat_norm(a) for a in aliases}:
            return cat
    try:
        conn.execute("INSERT OR IGNORE INTO categories(name) VALUES(?)", (canonical,))
        conn.commit()
    except Exception:
        pass
    return canonical

def _category_for_item_name(item_name, categories=None, current=''):
    """Infer a real Item Category from the existing Category Master; avoid weak partial-family matches."""
    if categories is None:
        try: categories=[str(r[0]).strip() for r in conn.execute("SELECT name FROM categories WHERE trim(COALESCE(name,''))<>'' ORDER BY name")]
        except Exception: categories=[]
    categories=[str(c).strip() for c in categories if str(c or '').strip() and str(c).strip().upper()!='UNCATEGORIZED']
    if not categories: return ''
    cur=str(current or '').strip()
    n=_cat_norm(item_name)
    if not n: return categories[0]
    audited = AUDITED_ITEM_CATEGORIES.get(n)
    if audited:
        return _resolve_audited_category(audited, categories)
    # Size/pack variants should inherit the audited base item category.
    for base_name, mapped_category in AUDITED_ITEM_CATEGORIES.items():
        if base_name and (n.startswith(base_name + ' ') or n.startswith(base_name + '-')):
            return _resolve_audited_category(mapped_category, categories)
    rules=[
      (('dry apricot','apricot seed','cashew','almond','pista','pistachio','walnut','raisins','raisin','kishmish','dates dry','dry dates','dry fruit','dry fruits','nuts','watermelon seeds','pumpkin seeds','sunflower seeds','melon seeds'), ('dry fruits and nuts','dry fruit and nuts','dry fruits','nuts and seeds','nuts')),
      (('dhaniya','coriander','jeera','heera','cumin','red chilli','chilli flakes','chili flakes','pepper','black pepper','turmeric','haldi','garam masala','cardamom','elaichi','cinnamon','dalchini','cloves','lavang','fennel','saunf','mustard seeds','methi','masala','spice','hing','asafoetida','star anise','bay leaf','biryani masala'), ('spices','masala','seasoning')),
      # Specific flower/tea items must be checked BEFORE dairy words. "butterfly"
      # contains the letters "butter" but is not a dairy product.
      (('butterfly blue pea','blue pea flower','butterfly pea','blue pea'), ('herbs and flowers','herbal tea','tea and herbal infusions')),
      (('ghee','butter','cheese','milk','paneer','curd','yogurt','yoghurt','cream','lassi','buttermilk','khoya'), ('dairy products','dairy','milk products')),
      (('sunflower oil','rice bran','groundnut oil','olive oil','sesame oil','cooking oil','edible oil','vanaspati','oil'), ('edible oil','oils and fats','oil and fats','oils')),
      (('tomato','onion','potato','carrot','cabbage','cauliflower','beans fresh','cucumber','capsicum','brinjal','okra','bhindi','vegetable','spinach','mint leaf','lemon grass'), ('vegetables','fresh vegetables','fresh produce')),
      (('apple','banana','orange','grapes','mango','papaya','pineapple','pomegranate','watermelon','fruit','guava','pear','kiwi','strawberry'), ('fruits','fresh fruits')),
      (('basmati rice','sona masoori','rice','wheat','atta','maida','flour','rava','sooji','suji','dal','lentil','moong','toor','tur dal','chana dal','urad','rajma','chickpea','besan','sugar','salt','jaggery','poha','puffed rice','vermicelli','pasta','noodles','oats','corn flour','cornflour','millet','ragi','sago','sabudana'), ('grocery','groceries','staples','grains and pulses','food grains','pulses','rice and grains','general grocery')),
      (('bread','bun','cake','pastry','biscuit','cookie','yeast','baking powder','baking soda','bread crumbs','rusk'), ('bakery','bakery products')),
      (('mineral water','soda','soft drink','juice','tea','coffee','cocoa','syrup','energy drink','beverage','drink'), ('beverages','drinks','water and beverages')),
      (('chicken','mutton','meat','beef','pork','lamb','poultry'), ('meat and poultry','meat','poultry')),
      (('prawn','prawns','shrimp','crab','seafood','squid','fish'), ('seafood','fish','fish and seafood')),
      (('ice cream','frozen','frozen peas','frozen corn'), ('frozen foods','frozen')),
      (('sauce','ketchup','vinegar','pickle','achar','chutney','mayonnaise','mustard sauce','soy sauce'), ('sauces and condiments','condiments','sauces','pickles')),
      (('detergent','dishwash','floor cleaner','toilet cleaner','phenyl','bleach','cleaner','sanitizer','tissue','mop','scrub','garbage bag'), ('cleaning supplies','housekeeping','cleaning')),
      (('foil','cling film','paper cup','paper plate','disposable','container','takeaway box','carry bag','straw','napkin','plastic cup','aluminium tray','aluminum tray'), ('disposables','packaging materials','packaging','disposable items')),
      (('chocolate','candy','toffee','sweet','confectionery','jelly','gum'), ('confectionery','sweets','chocolates')),
      (('canned','baked beans','tin food','tinned','corn kernel','olives'), ('canned foods','canned goods','tin foods')),
    ]
    family=None
    for needles,fam in rules:
        if any(re.search(r'(?<![a-z0-9])'+re.escape(_cat_norm(x))+r'(?![a-z0-9])', n) for x in needles):
            family=fam; break
    def score(cat,fam):
        cn=_cat_norm(cat); best=0
        for phrase in fam:
            pn=_cat_norm(phrase)
            # Only accept a real category phrase match. Weak single-word matches are unsafe:
            # e.g. 'FRUITS' must NOT win for the family 'DRY FRUITS AND NUTS'.
            if pn and pn in cn: best=max(best,100+len(pn))
        return best
    if family:
        ranked=sorted(((score(c,family),c) for c in categories),reverse=True)
        if ranked and ranked[0][0]>0: return ranked[0][1]
        # If this clear item family has no matching master category, create its canonical category.
        canonical=family[0].upper()
        try:
            conn.execute("INSERT OR IGNORE INTO categories(name) VALUES(?)",(canonical,))
            conn.commit()
            return canonical
        except Exception:
            pass
    # Keep an existing manually assigned category for items without a confident family rule.
    for c in categories:
        if cur and _cat_norm(c)==_cat_norm(cur): return c
    stop={'item','items','food','foods','other','general','product','products','and','the','for'}
    words=set(n.split())-stop; scored=[]
    for c in categories:
        overlap=len(words & (set(_cat_norm(c).split())-stop))
        if overlap: scored.append((overlap,c))
    if scored: return sorted(scored,reverse=True)[0][1]
    for preferred in ('general grocery','groceries','grocery','general items','other items','others'):
        for c in categories:
            if preferred in _cat_norm(c): return c
    return categories[0]

def repair_item_categories():
    """Apply the audited reference taxonomy to item/purchase/opening labels only; preserve all quantities and rates."""
    try:
        # Ensure reference categories exist before resolving the audited item map.
        for reference_category in REFERENCE_CATEGORY_MASTER:
            conn.execute("INSERT OR IGNORE INTO categories(name) VALUES(?)", (reference_category,))
        conn.commit()
        categories=[str(r[0]).strip() for r in conn.execute("SELECT name FROM categories WHERE trim(COALESCE(name,''))<>'' ORDER BY name")]
        categories=[c for c in categories if c.upper()!='UNCATEGORIZED']
        if not categories: return
        # Re-evaluate ALL item categories, not just blank/UNCATEGORIZED rows. This fixes
        # previously saved but incorrect labels such as Watermelon Seeds=GROCERY and Apricot=FRUITS.
        rows=conn.execute("SELECT name,COALESCE(category,'') FROM items").fetchall()
        for item,oldcat in rows:
            # Keep categories the user already set (manual Edit Category must survive restart).
            if str(oldcat or '').strip() and str(oldcat).strip().upper()!='UNCATEGORIZED':
                continue
            cat=_category_for_item_name(item,categories,oldcat)
            if cat and _cat_norm(cat)!=_cat_norm(oldcat):
                conn.execute("UPDATE items SET category=? WHERE name=?",(cat,item))
                conn.execute("UPDATE purchases SET category=? WHERE LOWER(TRIM(item))=LOWER(TRIM(?))",(cat,item))
                try: conn.execute("UPDATE opening_stock SET category=? WHERE LOWER(TRIM(item))=LOWER(TRIM(?))",(cat,item))
                except sqlite3.OperationalError: pass
        conn.execute("UPDATE purchases SET category=(SELECT i.category FROM items i WHERE LOWER(TRIM(i.name))=LOWER(TRIM(purchases.item))) WHERE EXISTS (SELECT 1 FROM items i WHERE LOWER(TRIM(i.name))=LOWER(TRIM(purchases.item)) AND TRIM(COALESCE(i.category,''))<>'' AND UPPER(TRIM(i.category))<>\'UNCATEGORIZED\')")
        conn.commit()
    except Exception as exc:
        try: conn.rollback()
        except Exception: pass
        print('Category auto-mapping skipped safely:',exc)

# One-time category cleanup v1: put clearly mismatched items into the category that fits them.
# Labels only (items / purchases / opening_stock / po_lines). Quantities and rates are never touched.
CATEGORY_CLEANUP_V1 = {
 'SAUCES AND CONDIMENTS': ['ACETO DI UVA ROSSO RED GRAPE VINEGAR','BALSAMIC VINEGAR','BBQ SAUCE','CHIKING VINEGAR','CHILLI BEAN SACUE','CHILLI GARLIC SAUCE','DARK SOY SAUCE','GHERKIN IN SYTHETIC VINEGAR','HOISION SAUCE','JAPANESE MAYONNAISE','KASUNDI MUSTARD SAUCE','LIGHT SOY SAUCE','MIRIN VINEGAR','PEPPER SAUCE','PLUM SAUCE','RICE COOKING SEASONING VINEGAR','RICE VINEGAR','SAKE VINEGAR','SHAO HUA COOKING VINEGAR','SPICY BLACK BEAN SAUCE','SRIRACHA HOT CHILLI SAUCE','SYNTHETIC VINEGAR','TERIYAKI SAUCE','TOMATO PUREE','VINAGRE DE JEREZ-SHERRY VINEGAR','WHITE WINE VINEGAR','WORECESTER SAUCE ( L& P SAUCE)','YELLOW BEAN SAUCE'],
 'CANNED FOODS': ['BAKED BEANS','BLACK OLIVE SLICED','BLACK PITTED OLIVES','GREEN PITTED OLIVES','CAPERBERRIES','CAPERS','BAMBOO SHOOTS','WHOLE PEELED TOMATO 2500GM','WHOLE PEELED TOMATO 2650GM','COCONUT MILK','ALPHONOSO MANGO PULP','RED CHERRY'],
 'DRY FRUITS AND NUTS': ['Watermeton Seeds'],
}
for _cat,_names in CATEGORY_CLEANUP_V1.items():
    for _n in _names: AUDITED_ITEM_CATEGORIES[_cat_norm(_n)]=_cat

def _one_time_category_cleanup_v1():
    try:
        if conn.execute("SELECT 1 FROM app_settings WHERE key='category_cleanup_v1'").fetchone(): return
        try:  # safety copy of the database before relabelling
            if REMOTE_MODE: raise RuntimeError('server keeps its own backups')
            _bk=sqlite3.connect(str(BACKUP_DIR/('inventory_before_category_cleanup_'+datetime.now().strftime('%Y%m%d_%H%M%S')+'.db')))
            conn.backup(_bk); _bk.close()
        except Exception as _e: print('Backup before category cleanup skipped:',_e)
        for cat,names in CATEGORY_CLEANUP_V1.items():
            conn.execute("INSERT OR IGNORE INTO categories(name) VALUES(?)",(cat,))
            for n in names:
                for tbl,col in (('items','name'),('purchases','item'),('opening_stock','item'),('po_lines','item')):
                    try: conn.execute(f"UPDATE {tbl} SET category=? WHERE LOWER(TRIM({col}))=LOWER(TRIM(?))",(cat,n))
                    except sqlite3.OperationalError: pass
        conn.execute("INSERT OR REPLACE INTO app_settings(key,value) VALUES('category_cleanup_v1',?)",(datetime.now().isoformat(),))
        conn.commit()
    except Exception as _ex:
        try: conn.rollback()
        except Exception: pass
        print('Category cleanup skipped safely:',_ex)

def _daily_backup():
    if REMOTE_MODE: return
    try:
        _name='inventory_daily_'+datetime.now().strftime('%Y%m%d')+'.db'
        _target=BACKUP_DIR/_name
        if not _target.exists():
            _bk=sqlite3.connect(str(_target)); conn.backup(_bk); _bk.close()
        _old=sorted(BACKUP_DIR.glob('inventory_daily_*.db'))
        for _f in _old[:-14]:
            try: _f.unlink()
            except Exception: pass
    except Exception as _e: print('Daily backup skipped:',_e)
_daily_backup()

_one_time_category_cleanup_v1()

# One-time cleanup v2: user does not use these categories. Items that were in them move to HK MATERIALS
# (labels only), then the unused category rows are removed. FRUITS is merged into FRESH FRUITS by
# _merge_duplicate_categories(). Quantities / rates / FIFO are never touched.
REMOVED_CATEGORIES_V2 = ('KITCHEN SUPPLIES','KITCHEN EQUIPMENT','ELECTRICAL ITEMS','IMPORTED')
def _one_time_category_cleanup_v2():
    try:
        if conn.execute("SELECT 1 FROM app_settings WHERE key='category_cleanup_v2'").fetchone(): return
        try:
            if REMOTE_MODE: raise RuntimeError('server keeps its own backups')
            _bk=sqlite3.connect(str(BACKUP_DIR/('inventory_before_category_cleanup2_'+datetime.now().strftime('%Y%m%d_%H%M%S')+'.db')))
            conn.backup(_bk); _bk.close()
        except Exception as _e: print('Backup before category cleanup 2 skipped:',_e)
        conn.execute("INSERT OR IGNORE INTO categories(name) VALUES('HK MATERIALS')")
        for old in REMOVED_CATEGORIES_V2:
            for tbl in ('items','purchases','opening_stock','po_lines'):
                try: conn.execute(f"UPDATE {tbl} SET category='HK MATERIALS' WHERE UPPER(TRIM(COALESCE(category,'')))=?",(old,))
                except sqlite3.OperationalError: pass
            conn.execute("DELETE FROM categories WHERE UPPER(TRIM(name))=?",(old,))
        conn.execute("INSERT OR REPLACE INTO app_settings(key,value) VALUES('category_cleanup_v2',?)",(datetime.now().isoformat(),))
        conn.commit()
    except Exception as _ex:
        try: conn.rollback()
        except Exception: pass
        print('Category cleanup 2 skipped safely:',_ex)
_one_time_category_cleanup_v2()
repair_item_categories()
_LAST_CONN_MSG=[0.0]
def _log_callback_exception(exc,val,tb):
    import traceback
    if isinstance(val,ConnectionError):
        now=_time_mod.time()
        if now-_LAST_CONN_MSG[0]>20:
            _LAST_CONN_MSG[0]=now
            try: messagebox.showwarning('Server not reachable','Cannot reach the inventory server.\n\n- Check this device has internet / WiFi.\n- Check the SERVER PC is ON and RUN_SERVER is running.\n\nNothing is lost. Please try again in a moment.')
            except Exception: pass
        return
    try:
        with open(BASE/'app_errors.log','a',encoding='utf-8') as _fh:
            _fh.write('\n['+datetime.now().strftime('%Y-%m-%d %H:%M:%S')+'] '+''.join(traceback.format_exception(exc,val,tb)))
    except Exception: pass
    try: traceback.print_exception(exc,val,tb)
    except Exception: pass
root=tk.Tk(); root.report_callback_exception=_log_callback_exception; root.title('Central Store - Inventory & Dispatch'); root.geometry('1280x820'); root.configure(bg='#eef3f8')

def edit_category_for_item(item_name=None):
    """Edit one item's category and synchronize category labels across its records only."""
    item_name = str(item_name or '').strip()
    if not item_name:
        messagebox.showwarning('Edit Category','Select an item first.')
        return
    row=conn.execute("SELECT COALESCE(category,'') FROM items WHERE LOWER(TRIM(name))=LOWER(TRIM(?))",(item_name,)).fetchone()
    if not row:
        messagebox.showerror('Edit Category',f'Item Master record not found: {item_name}')
        return
    win=tk.Toplevel(root); win.title('Edit Item Category'); win.transient(root); win.grab_set(); win.resizable(False,False)
    ttk.Label(win,text=f'Item: {item_name}',font=('Segoe UI',10,'bold')).pack(anchor='w',padx=14,pady=(14,6))
    ttk.Label(win,text='New Category').pack(anchor='w',padx=14)
    cats=[str(r[0]).strip() for r in conn.execute("SELECT name FROM categories WHERE TRIM(COALESCE(name,''))<>'' AND UPPER(TRIM(name))<>'UNCATEGORIZED' ORDER BY name")]
    if 'HERBS & FLOWERS' not in [c.upper() for c in cats]:
        conn.execute("INSERT OR IGNORE INTO categories(name) VALUES('HERBS & FLOWERS')"); conn.commit(); cats=[str(r[0]).strip() for r in conn.execute("SELECT name FROM categories WHERE TRIM(COALESCE(name,''))<>'' AND UPPER(TRIM(name))<>'UNCATEGORIZED' ORDER BY name")]
    cb=ttk.Combobox(win,width=38,values=cats,state='normal'); cb.pack(padx=14,pady=7); cb.set(row[0] or '')
    def save_cat():
        cat=cb.get().strip()
        if not cat:
            messagebox.showwarning('Edit Category','Enter or select a category.',parent=win); return
        try:
            conn.execute('INSERT OR IGNORE INTO categories(name) VALUES(?)',(cat,))
            conn.execute("UPDATE items SET category=? WHERE LOWER(TRIM(name))=LOWER(TRIM(?))",(cat,item_name))
            conn.execute("UPDATE purchases SET category=? WHERE LOWER(TRIM(item))=LOWER(TRIM(?))",(cat,item_name))
            conn.execute("UPDATE opening_stock SET category=? WHERE LOWER(TRIM(item))=LOWER(TRIM(?))",(cat,item_name))
            try: conn.execute("UPDATE po_lines SET category=? WHERE LOWER(TRIM(item))=LOWER(TRIM(?))",(cat,item_name))
            except sqlite3.OperationalError: pass
            conn.commit(); win.destroy()
            for fn in ('refresh_items','refresh_opening','refresh_purchase_table','stock','show_report','dashboard','refresh_item_lists','refresh_opening_dropdowns'):
                try: globals()[fn]()
                except Exception: pass
            messagebox.showinfo('Edit Category',f'{item_name} category changed to {cat}.\n\nStock quantities, rates, invoices and issues were not changed.')
        except Exception as ex:
            conn.rollback(); messagebox.showerror('Edit Category',str(ex),parent=win)
    buttons=ttk.Frame(win); buttons.pack(pady=(4,14))
    ttk.Button(buttons,text='SAVE CATEGORY',command=save_cat).pack(side='left',padx=5)
    ttk.Button(buttons,text='CANCEL',command=win.destroy).pack(side='left',padx=5)
style=ttk.Style(root)
try: style.theme_use('clam')
except: pass
style.configure('Color.TNotebook', background='#eef3f8', borderwidth=0)
style.configure('Color.TNotebook.Tab', font=('Segoe UI',10,'bold'), padding=(14,9), foreground='#17324d', background='#dbe7f3')
style.map('Color.TNotebook.Tab', background=[('selected','#123047')], foreground=[('selected','white')])
style.configure('Color.TFrame', background='#f7f9fc')
style.configure('Color.TLabel', background='#f7f9fc', foreground='#20364d', font=('Segoe UI',10))
style.configure('Color.TButton', font=('Segoe UI',9,'bold'), padding=(10,6), foreground='white', background='#2563eb')
style.map('Color.TButton', background=[('active','#1d4ed8')])
style.configure('Save.TButton', background='#059669')
style.map('Save.TButton', background=[('active','#047857')])
style.configure('Edit.TButton', background='#7c3aed')
style.map('Edit.TButton', background=[('active','#6d28d9')])
style.configure('Delete.TButton', background='#dc2626')
style.map('Delete.TButton', background=[('active','#b91c1c')])
nb=ttk.Notebook(root,style='Color.TNotebook'); nb.pack(fill='both',expand=True,padx=8,pady=8)


# Native Combobox dropdowns are used for all master/entry fields so mouse selection commits reliably.
# ---------- Item autocomplete list ----------
# While typing an item name, show a real list below the field.
# The user does NOT need to click the Combobox arrow.
class _EvY:
    def __init__(self,y=0): self.y=y

def _popup_place(cb,items,min_w=300):
    """Suggestion list drawn INSIDE the window (a placed Listbox). A separate pop-up window (Toplevel) could miss
    mouse clicks on some PCs: only the keyboard / combobox arrow worked."""
    top=cb.winfo_toplevel(); top.update_idletasks()
    x=cb.winfo_rootx()-top.winfo_rootx(); y=cb.winfo_rooty()-top.winfo_rooty()+cb.winfo_height()
    w=max(cb.winfo_width(),min_w); rows=max(1,min(len(items),8))
    lb=tk.Listbox(top,height=rows,activestyle='none',font=('Segoe UI',10),exportselection=False,selectbackground='#2563eb',selectforeground='white',bd=1,relief='solid',takefocus=0,highlightthickness=0)
    for v in items: lb.insert('end',v)
    lb.place(x=x,y=y,width=w); lb.lift()
    return lb

def _popup_wire(lb,pick_y,pick_enter,esc=None):
    """Mouse: hover highlights, single click / double click picks the row. Keyboard: Return picks, Escape closes."""
    def _hover(e):
        try:
            i=lb.nearest(e.y); lb.selection_clear(0,'end'); lb.selection_set(i)
        except Exception: pass
    def _click(e):
        y=e.y
        try: lb.after(1,lambda: pick_y(_EvY(y)))
        except Exception: pass
        return 'break'
    lb.bind('<Motion>',_hover); lb.bind('<Button-1>',_click); lb.bind('<Double-Button-1>',_click)
    lb.bind('<ButtonRelease-1>',lambda e:'break')
    lb.bind('<Return>',lambda e:(pick_enter(),'break')[1])
    if esc: lb.bind('<Escape>',lambda e:esc())

_autocomplete_popup = None
_autocomplete_list = None
_autocomplete_cb = None

def _hide_item_list(event=None):
    global _autocomplete_popup, _autocomplete_list
    if _autocomplete_popup is not None:
        try: _autocomplete_popup.destroy()
        except Exception: pass
    _autocomplete_popup = None
    _autocomplete_list = None

def _select_item_from_list(event=None):
    global _autocomplete_popup, _autocomplete_list
    try:
        if _autocomplete_list is None: return 'break'
        sel=_autocomplete_list.curselection()
        if event is not None and hasattr(event,'y'):
            try: sel=(_autocomplete_list.nearest(event.y),)   # click position decides the row
            except Exception: pass
        if not sel: return 'break'
        name=_autocomplete_list.get(sel[0])
        row=conn.execute("SELECT category,pack_size,COALESCE(pack_qty,1),COALESCE(NULLIF(pack_capacity_uom,''),NULLIF(uom,''),unit),COALESCE(NULLIF(uom,''),unit),COALESCE(gst,0),COALESCE(min_stock,0),COALESCE(min_stock_unit,'') FROM items WHERE name=?",(name,)).fetchone()
        if _autocomplete_cb is not None:
            _autocomplete_cb.delete(0,'end'); _autocomplete_cb.insert(0,name); _autocomplete_cb.icursor('end')
        # Only the Item Master form may be filled from Item Master data (Purchase/Issue screens fill their own fields below).
        if row and 'es' in globals() and _autocomplete_cb is globals().get('es',{}).get('name'):
            for k,val in zip(('category','pack_size','pack_qty','pack_capacity_uom','uom','gst','min_stock','min_stock_unit'),row):
                if k in es:
                    es[k].configure(state='normal') if hasattr(es[k],'configure') else None
                    es[k].set(str(val)) if isinstance(es[k],ttk.Combobox) else (es[k].delete(0,'end'),es[k].insert(0,str(val)))
        _hide_item_list()
        try:
            if _autocomplete_cb is not None and globals().get('_autocomplete_names_cache'): _autocomplete_cb['values']=_ac_base_names(_autocomplete_cb)
        except Exception: pass
        # FIX: choosing from the suggestion list used to only paste the name. Fire the same event as the native
        # dropdown so Purchase / Issue / Wastage / Opening screens fill Brand, Category, UOM, GST, stock etc.
        try:
            if _autocomplete_cb is not None and _autocomplete_cb is not globals().get('es',{}).get('name'):
                _autocomplete_cb.focus_set(); _autocomplete_cb.event_generate('<<ComboboxSelected>>')
        except Exception: pass
        return 'break'
    except Exception:
        _hide_item_list(); return 'break'

def attach_typeahead(cb, values_fn):
    """True type-ahead search using a separate Listbox popup.
    Native ttk Combobox dropdown is never filtered or opened while typing.
    """
    if cb is None: return
    try: cb.configure(state='normal')
    except Exception: pass
    popup={'win':None,'list':None,'items':[]}
    def hide(event=None):
        w=popup['win']
        if w is not None:
            try: w.destroy()
            except Exception: pass
        popup['win']=None; popup['list']=None; popup['items']=[]
    def choose(event=None):
        lb=popup['list']
        if lb is None or not lb.size(): return None
        sel=lb.curselection()
        if not sel: sel=(0,)
        value=str(popup['items'][sel[0]])
        try:
            cb.delete(0,'end'); cb.insert(0,value); cb.icursor('end'); cb.focus_set()
            cb['values']=[str(v) for v in (values_fn() or []) if str(v).strip()]
        except Exception: pass
        hide(); return 'break'
    def show(event=None):
        try:
            typed=cb.get().strip().lower()
            vals=[str(v) for v in (values_fn() or []) if str(v).strip()]
            matches=[v for v in vals if typed in v.lower()] if typed else vals
            seen=set(); matches=[v for v in matches if not (v.lower() in seen or seen.add(v.lower()))]
            matches.sort(key=lambda v:(not v.lower().startswith(typed),v.lower()))
            try: cb['values']=matches if matches else vals     # native dropdown shows only matching vendors too
            except Exception: pass
            hide()
            if not matches: return
            popup['items']=matches[:12]
            lb=_popup_place(cb,popup['items'],240)
            _popup_wire(lb,lambda e:(lb.selection_clear(0,'end'),lb.selection_set(lb.nearest(e.y)),choose()),choose,lambda:(hide(),'break')[1])
            popup['win']=lb; popup['list']=lb
        except Exception: hide()
    def down(event=None):
        lb=popup['list']
        if lb is not None and lb.size():
            lb.selection_clear(0,'end'); lb.selection_set(0); lb.activate(0)
            return 'break'
    cb.bind('<KeyRelease>',lambda e: None if e.keysym in ('Up','Down','Return','Escape','Tab') else show(e),add='+')
    cb.bind('<Down>',down,add='+')
    cb.bind('<Up>',lambda e: None,add='+')
    cb.bind('<Return>',choose,add='+')
    cb.bind('<Escape>',lambda e:(hide(),'break')[1],add='+')
    cb.bind('<FocusOut>',lambda e:root.after(250,hide),add='+')
    cb.bind('<Button-1>',lambda e:hide(),add='+')
    return show

def attach_item_autocomplete(cb):
    """Attach item-name autocomplete without opening suggestions on focus.
    Suggestions are shown ONLY after the user types at least one character.
    CLEAR/Escape/focus changes close both our popup and the native Combobox list.
    """
    if cb is None: return
    # Prevent duplicate bindings when the screen setup and final safety pass both run.
    if getattr(cb, '_item_autocomplete_attached', False):
        return getattr(cb, '_item_autocomplete_refresh', None)
    try: cb.configure(state='normal')
    except Exception: pass
    cb._item_autocomplete_attached = True

    def close_all(event=None):
        _hide_item_list()
        # Close the native ttk Combobox popup directly.
        # Do NOT generate <Escape> here: this handler itself is bound to
        # <Escape>, so event_generate('<Escape>') would recurse forever.
        try:
            cb.tk.call('ttk::combobox::Unpost', cb._w)
        except Exception:
            pass
        return 'break' if event is not None else None

    def refresh_values(event=None):
        global _autocomplete_popup, _autocomplete_list, _autocomplete_cb, _autocomplete_names_cache
        # Cache names; querying SQLite and rebuilding a popup for every key made typing lag.
        typed = cb.get().strip()
        _hide_item_list()
        if not typed:
            try:
                if globals().get('_autocomplete_names_cache'): cb['values']=_ac_base_names(cb)
            except Exception: pass
            return
        try:
            # Cache the names but rebuild when Item Master changes (new/renamed items were missing from suggestions before).
            _sig=conn.execute("SELECT COUNT(*),COALESCE(MAX(id),0),COALESCE(SUM(LENGTH(name)),0) FROM items").fetchone()
            if '_autocomplete_names_cache' not in globals() or globals().get('_autocomplete_sig')!=tuple(_sig):
                _autocomplete_names_cache=[str(r[0]) for r in conn.execute("SELECT name FROM items WHERE name IS NOT NULL AND name<>'' ORDER BY name")]
                globals()['_autocomplete_sig']=tuple(_sig)
            low = typed.casefold(); _base = _ac_base_names(cb)
            _all_matches = [x for x in _base if low in x.casefold()]
            _all_matches.sort(key=lambda x: (not x.casefold().startswith(low), x.casefold()))   # names STARTING with the typed text first
            vals = _all_matches[:8]
            # Native dropdown (arrow button / Down key) now lists ONLY the matching items, not all items.
            try: cb['values'] = _all_matches if _all_matches else _base
            except Exception: pass
        except Exception:
            vals = []
        if not vals: return
        _autocomplete_cb = cb
        try:
            _autocomplete_list = _popup_place(cb, vals, 300); _autocomplete_popup = _autocomplete_list
            _popup_wire(_autocomplete_list, _select_item_from_list, lambda: _select_item_from_list(None), lambda: (close_all(), 'break')[1])
        except Exception as _pe:
            print('Suggestion list error:',_pe); _hide_item_list()

    # Arrow / Enter / Tab key RELEASE must not rebuild the popup (that cleared the highlighted row = 'arrow down does not select').
    cb.bind('<KeyRelease>', lambda e: None if e.keysym in ('Up','Down','Return','KP_Enter','Escape','Tab','Left','Right','Home','End','Shift_L','Shift_R','Control_L','Control_R','Alt_L','Alt_R') else refresh_values(e), add='+')
    def _ac_move(delta):
        lb=_autocomplete_list
        if lb is None or not lb.size(): return None          # no suggestions: normal behaviour
        cur=lb.curselection()
        i=(cur[0]+delta) if cur else (0 if delta>0 else lb.size()-1)
        i=max(0,min(lb.size()-1,i))
        lb.selection_clear(0,'end'); lb.selection_set(i); lb.activate(i); lb.see(i)
        return 'break'      # IMPORTANT: must be the string 'break' so the native full-list dropdown does NOT open
    def _ac_enter(event=None):
        lb=_autocomplete_list
        if lb is not None and lb.size() and lb.curselection():
            return _select_item_from_list()
        return None
    cb.bind('<Down>', lambda e: _ac_move(1), add='+')
    cb.bind('<Up>', lambda e: _ac_move(-1), add='+')
    cb.bind('<Return>', _ac_enter, add='+')
    # IMPORTANT: focus must NOT call refresh_values. It only closes any stale popup.
    cb.bind('<FocusIn>', close_all, add='+')
    cb.bind('<FocusOut>', lambda e: root.after(700, _hide_item_list), add='+')
    cb.bind('<Escape>', close_all, add='+')
    cb._item_autocomplete_refresh = refresh_values
    return refresh_values

def today(): return datetime.now().strftime('%Y-%m-%d')
def parse_date(v):
    try: datetime.strptime(v,'%Y-%m-%d'); return True
    except: return False
def norm_date(v):
    """'2026-10-2' -> '2026-10-02' so dates sort / compare correctly as text."""
    t=str(v or '').strip()
    for cand in (t,t[:10]):
        try: return datetime.strptime(cand,'%Y-%m-%d').strftime('%Y-%m-%d')
        except Exception: pass
    return t

def master_tab(title, table, fields, widths=None):
    f=ttk.Frame(nb,style='Color.TFrame'); nb.add(f,text=title)
    banner=tk.Frame(f,bg='#123047',height=58); banner.pack(fill='x',padx=10,pady=(10,4)); banner.pack_propagate(False)
    tk.Label(banner,text=title.upper(),font=('Segoe UI',16,'bold'),bg='#123047',fg='white').pack(side='left',padx=18,pady=10)
    tk.Label(banner,text='Manage and maintain your inventory master data',font=('Segoe UI',9),bg='#123047',fg='#dbeafe').pack(side='left',padx=4)
    form=ttk.Frame(f,style='Color.TFrame'); form.pack(pady=10); es={}
    for i,x in enumerate(fields):
        ttk.Label(form,text=x.title(),style='Color.TLabel').grid(row=i,column=0,padx=6,pady=4)
        e=ttk.Entry(form,width=34); e.grid(row=i,column=1,padx=6,pady=4); es[x]=e
    tv=ttk.Treeview(f,columns=('id',)+tuple(fields),show='headings',height=18); tv.column('id',width=55)
    tv.heading('id',text='ID')
    for x in fields: tv.heading(x,text=x.title()); tv.column(x,width=(widths or {}).get(x,180))
    tv.pack(fill='both',expand=True,padx=8)
    selected=[None]
    def refresh():
        tv.delete(*tv.get_children())
        for r in conn.execute(f"SELECT id,{','.join(fields)} FROM {table} ORDER BY id DESC"): tv.insert('','end',values=r)
    def clear():
        selected[0]=None
        for e in es.values(): e.delete(0,'end')
    def save():
        vals=[es[x].get().strip() for x in fields]
        if not vals[0]: return messagebox.showerror('Error',f'{fields[0].title()} is required.')
        try:
            if selected[0]: conn.execute(f"UPDATE {table} SET {','.join(x+'=?' for x in fields)} WHERE id=?",vals+[selected[0]])
            else: conn.execute(f"INSERT INTO {table}({','.join(fields)}) VALUES({','.join('?'*len(fields))})",vals)
            conn.commit(); clear(); refresh()
        except Exception as ex: messagebox.showerror('Error',str(ex))
    def edit(_=None):
        sel=tv.selection()
        if not sel: return
        vals=tv.item(sel[0],'values'); selected[0]=int(vals[0])
        for k,v in zip(fields,vals[1:]): es[k].delete(0,'end'); es[k].insert(0,v)
    def delete():
        sel=tv.selection()
        if not sel: return
        if messagebox.askyesno('Delete','Delete selected record?'):
            conn.execute(f'DELETE FROM {table} WHERE id=?',(tv.item(sel[0],'values')[0],)); conn.commit(); refresh(); clear()
    b=ttk.Frame(f,style='Color.TFrame'); b.pack(pady=7); ttk.Button(b,text='ADD / SAVE',command=save,style='Save.TButton').pack(side='left',padx=4); ttk.Button(b,text='EDIT SELECTED',command=edit,style='Edit.TButton').pack(side='left',padx=4); ttk.Button(b,text='DELETE',command=delete,style='Delete.TButton').pack(side='left',padx=4); ttk.Button(b,text='CLEAR',command=clear,style='Color.TButton').pack(side='left',padx=4)
    tv.bind('<Double-1>',edit); refresh(); return refresh

master_tab('Internal Stores','departments',['name'])
master_tab('Item Categories','categories',['name'])
# Vendor Master + Opening Balance
f=ttk.Frame(nb,style='Color.TFrame'); nb.add(f,text='Vendor Master')
banner=tk.Frame(f,bg='#0f766e',height=58); banner.pack(fill='x',padx=10,pady=(10,4)); banner.pack_propagate(False)
tk.Label(banner,text='VENDOR MASTER',font=('Segoe UI',16,'bold'),bg='#0f766e',fg='white').pack(side='left',padx=18,pady=10)
tk.Label(banner,text='Vendor details, opening balance and outstanding ledger',font=('Segoe UI',9),bg='#0f766e',fg='#ccfbf1').pack(side='left',padx=4)
vform=ttk.Frame(f,style='Color.TFrame'); vform.pack(pady=8)
ve={}
for i,(k,l) in enumerate([('name','Vendor Name'),('phone','Phone'),('opening_balance','Opening Balance')]):
    ttk.Label(vform,text=l).grid(row=i,column=0,padx=6,pady=3)
    e=ttk.Entry(vform,width=34); e.grid(row=i,column=1,padx=6,pady=3); ve[k]=e
ttk.Label(vform,text='Supplies Categories').grid(row=3,column=0,padx=6,pady=3,sticky='n')
_vcf=ttk.Frame(vform); _vcf.grid(row=3,column=1,padx=6,pady=3)
vcat_lb=tk.Listbox(_vcf,selectmode='multiple',exportselection=False,height=5,width=34); vcat_lb.pack(side='left')
_vcsb=ttk.Scrollbar(_vcf,orient='vertical',command=vcat_lb.yview); _vcsb.pack(side='left',fill='y'); vcat_lb.config(yscrollcommand=_vcsb.set)
ttk.Label(vform,text='Click to tick ONLY the categories this vendor supplies (e.g. SEA FOODS).  Nothing ticked = all items allowed.').grid(row=4,column=0,columnspan=2,pady=(0,3))
ttk.Label(vform,text='Opening Balance As On (YYYY-MM-DD)').grid(row=5,column=0,padx=6,pady=3)
ve['opening_date']=ttk.Entry(vform,width=34); ve['opening_date'].grid(row=5,column=1,padx=6,pady=3)
ttk.Label(vform,text='Opening Balance counts from this date (ex: 2026-11-01). Blank = from the very first month.',foreground='#0f766e').grid(row=6,column=0,columnspan=2,pady=(0,3))
def refresh_vendor_cat_list(selected=None):
    keep={str(x).upper().strip() for x in selected} if selected is not None else {vcat_lb.get(i).upper().strip() for i in vcat_lb.curselection()}
    vcat_lb.delete(0,'end')
    for (n,) in conn.execute("SELECT name FROM categories WHERE UPPER(TRIM(name))<>'UNCATEGORIZED' ORDER BY name").fetchall():
        vcat_lb.insert('end',n)
        if str(n).upper().strip() in keep: vcat_lb.selection_set('end')
def vendor_categories_of(vendor):
    if not str(vendor or '').strip(): return []
    return [r[0] for r in conn.execute('SELECT category FROM vendor_categories WHERE LOWER(TRIM(vendor))=LOWER(TRIM(?)) ORDER BY category',(vendor,))]
vsel=[None]
vmonth_var=tk.StringVar(value='ALL TIME')
_vmf=ttk.Frame(f,style='Color.TFrame'); _vmf.pack(fill='x',padx=10,pady=(0,4))
ttk.Label(_vmf,text='Show Month:').pack(side='left')
vmonth_cb=ttk.Combobox(_vmf,textvariable=vmonth_var,state='readonly',width=14,values=['ALL TIME']); vmonth_cb.pack(side='left',padx=6)
ttk.Label(_vmf,text='ALL TIME = full history.  Pick a month = that month\'s Opening, Credit given, Payment received and Closing balance.').pack(side='left',padx=6)
vmonth_cb.bind('<<ComboboxSelected>>',lambda e:refresh_vendors())
vtv=ttk.Treeview(f,columns=('id','name','phone','opening','purchase','cash','payments','outstanding','cats'),show='headings',height=7)
vtv.tag_configure('total',background='#dbeafe',font=('Segoe UI',10,'bold'))
for k,l,w in [('id','ID',45),('name','Vendor',180),('phone','Phone',120),('opening','Opening Balance',110),('purchase','Credit Purchases',120),('cash','Cash Purchases',110),('payments','Payments',100),('outstanding','Outstanding',120),('cats','Supplies Categories',230)]:
    vtv.heading(k,text=l); vtv.column(k,width=w)
vtv.pack(fill='x',padx=8)
def purchase_invoice_line_taxable(supplier, invoice, dt, ptype=None):
    q="SELECT qty,pack_qty,uom,rate,pack_size,gst FROM purchases WHERE supplier=? AND invoice=? AND dt=?"
    args=[supplier,invoice,dt]
    if ptype:
        q += " AND UPPER(COALESCE(purchase_type,'CREDIT'))=?"; args.append(str(ptype).upper())
    rows=list(conn.execute(q,args))
    subtotal=sum(purchase_total_amount(r[0],r[1],r[2],r[3],r[4]) for r in rows)
    return subtotal, rows

def purchase_invoice_total_for(supplier, invoice, dt, ptype=None):
    subtotal, rows = purchase_invoice_line_taxable(supplier,invoice,dt,ptype)
    if not rows: return 0.0
    ch=conn.execute('SELECT discount_type,discount_value,discount_amount,transport,transport_gst,round_off,discount_gst FROM purchase_invoice_charges WHERE supplier=? AND invoice=? AND dt=? ORDER BY id DESC LIMIT 1',(supplier,invoice,dt)).fetchone()
    dgst_saved=None
    if ch:
        dtype,dval,damount,transport,tgst,roundoff,dgst_saved=ch
        discount=float(damount or 0)
        transport=float(transport or 0); tgst=float(tgst or 0); roundoff=float(roundoff or 0)
    else:
        discount=0.0; transport=0.0; tgst=0.0; roundoff=0.0
    # Allocate invoice discount proportionally across item lines before item GST.
    taxable_after_discount=max(0.0, subtotal-discount)
    item_gst=0.0
    for q,cap,uom,rate,pack,gst in rows:
        line_base=purchase_total_amount(q,cap,uom,rate,pack)
        share=(line_base/subtotal) if subtotal else 0.0
        if dgst_saved is None:      # OLD invoice (saved before 'Discount GST %' existed): original calculation kept
            discounted=max(0.0,line_base-discount*share)
            item_gst += discounted*float(gst or 0)/100.0
        else:                       # GST on full item amount
            item_gst += line_base*float(gst or 0)/100.0
    if dgst_saved is not None: item_gst -= discount*float(dgst_saved or 0)/100.0
    transport_gst_amount=transport*tgst/100.0
    return taxable_after_discount + transport + item_gst + transport_gst_amount + roundoff

def sync_purchase_types_and_vendor_transactions():
    try:
        rows=conn.execute('SELECT id,supplier,invoice FROM purchases').fetchall()
        for pid,vendor,invoice in rows:
            cur=conn.execute("SELECT purchase_type FROM purchases WHERE id=?",(pid,)).fetchone()
            if cur and not cur[0]:
                tr=conn.execute("SELECT type FROM vendor_transactions WHERE vendor=? AND reference=? AND type IN ('CASH_PURCHASE','CREDIT_PURCHASE') ORDER BY id DESC LIMIT 1",(vendor,invoice)).fetchone()
                pt='CASH' if tr and tr[0]=='CASH_PURCHASE' else 'CREDIT'
                conn.execute('UPDATE purchases SET purchase_type=? WHERE id=?',(pt,pid))
        conn.execute("DELETE FROM vendor_transactions WHERE type IN ('CASH_PURCHASE','CREDIT_PURCHASE')")
        groups=conn.execute("SELECT supplier,invoice,UPPER(COALESCE(purchase_type,'CREDIT')),dt FROM purchases GROUP BY supplier,invoice,UPPER(COALESCE(purchase_type,'CREDIT')),dt").fetchall()
        for vendor,invoice,ptype,dt in groups:
            amount=purchase_invoice_total_for(vendor,invoice,dt,ptype)
            conn.execute("INSERT INTO vendor_transactions(dt,vendor,type,reference,amount,note) VALUES(?,?,?,?,?,?)",(dt,vendor,'CASH_PURCHASE' if str(ptype).upper()=='CASH' else 'CREDIT_PURCHASE',invoice,amount,'Purchase Invoice'))
        conn.commit()
    except Exception:
        pass

# Purchase pricing helper: Rate / Unit is ALWAYS the price of the purchased unit.
# Pack Size only converts that purchased unit into the base UOM for stock/FIFO.
def purchase_total_amount(qty, pack_qty, uom, rate, pack_type):
    q=float(qty or 0); r=float(rate or 0)
    return q*r

def purchase_invoice_amount(qty, pack_qty, uom, rate, pack_type, gst):
    base=purchase_total_amount(qty, pack_qty, uom, rate, pack_type)
    return base * (1 + float(gst or 0) / 100)

def uom_multiplier(from_uom, to_uom):
    a=str(from_uom or '').strip().upper(); b=str(to_uom or '').strip().upper()
    if not a or not b or a==b: return 1.0
    if {a,b}=={'NOS','PCS'}: return 1.0
    if a=='G' and b=='KG': return 0.001
    if a=='KG' and b=='G': return 1000.0
    if a=='ML' and b=='LTR': return 0.001
    if a=='LTR' and b=='ML': return 1000.0
    return 1.0

def pack_to_base_qty(qty_packs, pack_capacity, capacity_uom, base_uom):
    return float(qty_packs or 0) * float(pack_capacity or 1) * uom_multiplier(capacity_uom or base_uom, base_uom)

def purchase_rate_per_base(pack_qty, capacity_uom, base_uom, rate, pack_type):
    cap=float(pack_qty or 1); r=float(rate or 0)
    base_per_pack=cap*uom_multiplier(capacity_uom or base_uom, base_uom)
    return r/base_per_pack if base_per_pack else r

def vendor_outstanding(name):
    opening=float(conn.execute('SELECT COALESCE(opening_balance,0) FROM suppliers WHERE name=?',(name,)).fetchone()[0] or 0)
    credit=0.0
    groups=conn.execute("SELECT supplier,invoice,dt FROM purchases WHERE supplier=? AND UPPER(COALESCE(purchase_type,'CREDIT'))='CREDIT' GROUP BY supplier,invoice,dt",(name,)).fetchall()
    for vendor,invoice,dt in groups: credit += purchase_invoice_total_for(vendor,invoice,dt,'CREDIT')
    pay=float(conn.execute("SELECT COALESCE(SUM(amount),0) FROM vendor_transactions WHERE vendor=? AND type='PAYMENT'",(name,)).fetchone()[0] or 0)
    return opening+credit-pay

# ---------- V3: vendor monthly ledger (Opening / Credit given / Payment / Closing) ----------
# Same numbers as vendor_outstanding(): opening balance + credit invoice totals - payments.
def _ym_list(a,b):
    try:
        y,m=int(a[:4]),int(a[5:7]); y2,m2=int(b[:4]),int(b[5:7])
    except Exception:
        return []
    out=[]
    while (y,m)<=(y2,m2) and len(out)<600:
        out.append(f'{y:04d}-{m:02d}'); m+=1
        if m>12: y+=1; m=1
    return out
def _shift_month(ym,k):
    y,m=int(ym[:4]),int(ym[5:7]); t=y*12+(m-1)+k
    return f'{t//12:04d}-{t%12+1:02d}'
def _vendor_ledger_data(vendor=None):
    data={}
    q="SELECT name,COALESCE(opening_balance,0),COALESCE(opening_date,'') FROM suppliers"; a=()
    if vendor: q+=' WHERE name=?'; a=(vendor,)
    for name,op,od in conn.execute(q,a): data[name]={'opening':float(op or 0),'opening_ym':(str(od)[:7] if len(str(od))>=7 else ''),'credit':{},'cash':{},'pay':{}}
    q="SELECT supplier,invoice,dt FROM purchases WHERE UPPER(COALESCE(purchase_type,'CREDIT'))='CREDIT'"; a=()
    if vendor: q+=' AND supplier=?'; a=(vendor,)
    q+=' GROUP BY supplier,invoice,dt'
    for sup,inv,dt in conn.execute(q,a).fetchall():
        if sup in data:
            ym=str(dt or '')[:7]; data[sup]['credit'][ym]=data[sup]['credit'].get(ym,0.0)+purchase_invoice_total_for(sup,inv,dt,'CREDIT')
    q="SELECT supplier,invoice,dt FROM purchases WHERE UPPER(COALESCE(purchase_type,'CREDIT'))='CASH'"; a=()
    if vendor: q+=' AND supplier=?'; a=(vendor,)
    q+=' GROUP BY supplier,invoice,dt'
    for sup,inv,dt in conn.execute(q,a).fetchall():
        if sup in data:
            ym=str(dt or '')[:7]; data[sup]['cash'][ym]=data[sup]['cash'].get(ym,0.0)+purchase_invoice_total_for(sup,inv,dt,'CASH')
    q="SELECT vendor,substr(dt,1,7),SUM(amount) FROM vendor_transactions WHERE type='PAYMENT'"; a=()
    if vendor: q+=' AND vendor=?'; a=(vendor,)
    q+=' GROUP BY vendor,substr(dt,1,7)'
    for v,ym,amt in conn.execute(q,a).fetchall():
        if v in data: data[v]['pay'][ym or '']=float(amt or 0)
    return data
def _ledger_values(d,ym):
    _oy=d.get('opening_ym','')
    op=(d['opening'] if (not _oy or _oy<=ym) else 0.0)+sum(v for m,v in d['credit'].items() if m<ym)-sum(v for m,v in d['pay'].items() if m<ym)
    cr=d['credit'].get(ym,0.0); pa=d['pay'].get(ym,0.0)
    return op,cr,pa,op+cr-pa
def _ledger_all_months(data):
    s=set()
    for d in data.values():
        for m in list(d['credit'])+list(d['pay'])+list(d.get('cash',{})):
            if len(m)==7 and m[4]=='-': s.add(m)
    return sorted(s)
def vendor_ledger_rows(from_ym,to_ym,vendor=None):
    data=_vendor_ledger_data(vendor); rows=[]; tc=tcash=tp=0.0
    for name in sorted(data,key=lambda x:x.lower()):
        for ym in _ym_list(from_ym,to_ym):
            op,cr,pa,cl=_ledger_values(data[name],ym); cash=data[name].get('cash',{}).get(ym,0.0)
            if max(abs(op),abs(cr),abs(pa),abs(cash))<0.005: continue
            _d=data[name]; tot=_d['opening']+sum(_d['credit'].values())-sum(_d['pay'].values())
            rows.append((ym,name,round(op,2),round(cr,2),round(cash,2),round(cr+cash,2),round(pa,2),round(cash+pa,2),round(cl,2),round(tot,2))); tc+=cr; tcash+=cash; tp+=pa
    if rows: rows.append(('','TOTAL','',round(tc,2),round(tcash,2),round(tc+tcash,2),round(tp,2),round(tcash+tp,2),'',''))
    return rows

def refresh_vendors():
    vtv.delete(*vtv.get_children())
    data=_vendor_ledger_data(); months=_ledger_all_months(data)
    try: vmonth_cb['values']=['ALL TIME']+list(reversed(months))
    except Exception: pass
    sel=vmonth_var.get()
    if sel!='ALL TIME' and sel not in months: sel='ALL TIME'; vmonth_var.set(sel)
    if sel=='ALL TIME':
        heads=('Opening Balance','Credit Purchases','Cash Purchases','Payments','Outstanding (Pending)')
    else:
        heads=(f'Opening ({sel})','Credit in Month','Cash Purchases in Month','Payment in Month','Closing (Pending)')
    for k,t in zip(('opening','purchase','cash','payments','outstanding'),heads): vtv.heading(k,text=t)
    T=[0.0,0.0,0.0,0.0,0.0]
    for rid,name,phone in conn.execute('SELECT id,name,phone FROM suppliers ORDER BY name').fetchall():
        d=data.get(name)
        if not d: continue
        if sel=='ALL TIME':
            op=d['opening']; cr=sum(d['credit'].values()); cash=sum(d.get('cash',{}).values()); pa=sum(d['pay'].values()); cl=op+cr-pa
        else:
            op,cr,pa,cl=_ledger_values(d,sel); cash=d.get('cash',{}).get(sel,0.0)
        for i,v in enumerate((op,cr,cash,pa,cl)): T[i]+=v
        vtv.insert('','end',values=(rid,name,phone or '',f'₹{op:,.2f}',f'₹{cr:,.2f}',f'₹{cash:,.2f}',f'₹{pa:,.2f}',f'₹{cl:,.2f}',', '.join(vendor_categories_of(name))))
    vtv.insert('','end',values=('','TOTAL','',f'₹{T[0]:,.2f}',f'₹{T[1]:,.2f}',f'₹{T[2]:,.2f}',f'₹{T[3]:,.2f}',f'₹{T[4]:,.2f}',''),tags=('total',))
def clear_vendor():
    vsel[0]=None
    for e in ve.values(): e.delete(0,'end')
    try: refresh_vendor_cat_list([])
    except NameError: pass
def save_vendor():
    name=ve['name'].get().strip(); phone=ve['phone'].get().strip()
    if not name: return messagebox.showerror('Vendor','Vendor Name is required.')
    try: opening=float(ve['opening_balance'].get() or 0)
    except: return messagebox.showerror('Vendor','Opening Balance must be a number.')
    odate=ve['opening_date'].get().strip()
    if odate and not parse_date(odate): return messagebox.showerror('Vendor','Opening Balance As On date must be YYYY-MM-DD (or leave blank).')
    try:
        chosen=[vcat_lb.get(i) for i in vcat_lb.curselection()]
        if vsel[0]:
            if not admin_approval('Edit a Vendor'): return
            _old=conn.execute('SELECT name FROM suppliers WHERE id=?',(vsel[0],)).fetchone()
            conn.execute('UPDATE suppliers SET name=?,phone=?,opening_balance=?,opening_date=? WHERE id=?',(name,phone,opening,odate,vsel[0]))
            if _old and _old[0]!=name: conn.execute('UPDATE vendor_categories SET vendor=? WHERE vendor=?',(name,_old[0]))
        else: conn.execute('INSERT INTO suppliers(name,phone,opening_balance,opening_date) VALUES(?,?,?,?)',(name,phone,opening,odate))
        conn.execute('DELETE FROM vendor_categories WHERE vendor=?',(name,))
        for _c in chosen: conn.execute('INSERT OR IGNORE INTO vendor_categories(vendor,category) VALUES(?,?)',(name,_c))
        conn.commit(); clear_vendor(); refresh_vendors(); refresh_purchase_dropdowns(); fill_filters(); dashboard(); refresh_item_vendor_lists()
    except sqlite3.IntegrityError: messagebox.showerror('Vendor','Vendor name already exists.')
def edit_vendor(_=None):
    s=vtv.selection()
    if not s:return
    v=vtv.item(s[0],'values')
    if not str(v[0]).strip(): return
    vsel[0]=int(v[0])
    _ob=conn.execute("SELECT COALESCE(opening_balance,0),COALESCE(opening_date,'') FROM suppliers WHERE id=?",(vsel[0],)).fetchone()
    for k,x in [('name',v[1]),('phone',v[2]),('opening_balance',_ob[0] if _ob else 0),('opening_date',_ob[1] if _ob else '')]: ve[k].delete(0,'end'); ve[k].insert(0,x)
    refresh_vendor_cat_list(vendor_categories_of(v[1]))
@_needs_admin('Delete a Vendor')
def delete_vendor():
    s=vtv.selection()
    if s and not str(vtv.item(s[0],'values')[0]).strip(): return
    if s and messagebox.askyesno('Delete','Delete selected vendor?'):
        conn.execute('DELETE FROM vendor_categories WHERE vendor=?',(vtv.item(s[0],'values')[1],)); conn.execute('DELETE FROM suppliers WHERE id=?',(vtv.item(s[0],'values')[0],)); conn.commit(); refresh_vendors(); refresh_purchase_dropdowns(); fill_filters(); dashboard()
vb=ttk.Frame(f); vb.pack(pady=7)
for txt,cmd,sty in [('ADD / SAVE VENDOR',save_vendor,'Save.TButton'),('EDIT SELECTED',edit_vendor,'Edit.TButton'),('DELETE',delete_vendor,'Delete.TButton'),('CLEAR',clear_vendor,'Color.TButton')]: ttk.Button(vb,text=txt,command=cmd,style=sty).pack(side='left',padx=4)
vtv.bind('<Double-1>',edit_vendor); refresh_vendors(); refresh_vendor_cat_list([])

# ---------- V4: Vendor history (ALL purchases - CREDIT and CASH - plus payments) ----------
def vendor_history_rows(vendor=None):
    out=[]
    q="SELECT dt,supplier,invoice,UPPER(COALESCE(purchase_type,'CREDIT')),COALESCE(MAX(grn_no),'') FROM purchases"; a=()
    if vendor: q+=' WHERE supplier=?'; a=(vendor,)
    q+=" GROUP BY dt,supplier,invoice,UPPER(COALESCE(purchase_type,'CREDIT'))"
    for dt,sup,inv,pt,grn in conn.execute(q,a).fetchall():
        amt=purchase_invoice_total_for(sup,inv,dt,pt)
        ch=conn.execute("SELECT COALESCE(pay_mode,''),COALESCE(pay_ref,''),COALESCE(pay_note,'') FROM purchase_invoice_charges WHERE supplier=? AND invoice=? AND dt=? ORDER BY id DESC LIMIT 1",(sup,inv,dt)).fetchone() or ('','','')
        mode=(ch[0] or '-') if pt=='CASH' else 'ON CREDIT'
        out.append((str(dt)[:10],sup,pt,grn,inv,mode,ch[1] if pt=='CASH' else '',round(amt,2),ch[2] if pt=='CASH' else ''))
    q="SELECT dt,vendor,reference,amount,note FROM vendor_transactions WHERE type='PAYMENT'"; a=()
    if vendor: q+=' AND vendor=?'; a=(vendor,)
    for dt,v,ref,amt,note in conn.execute(q,a).fetchall():
        out.append((str(dt)[:10],v,'PAYMENT','','','PAID',ref or '',round(float(amt or 0),2),note or ''))
    out.sort(key=lambda r:(r[0],r[1]),reverse=True)
    return out
vh_f=ttk.LabelFrame(f,text='VENDOR HISTORY - all purchases (CREDIT + CASH) and payments',padding=4); vh_f.pack(fill='both',expand=True,padx=8,pady=(0,8))
vh_top=ttk.Frame(vh_f); vh_top.pack(fill='x',pady=(0,3))
vh_vendor_var=tk.StringVar(value='ALL VENDORS'); vh_type_var=tk.StringVar(value='ALL')
ttk.Label(vh_top,text='Vendor:').pack(side='left')
vh_vendor_cb=ttk.Combobox(vh_top,textvariable=vh_vendor_var,state='readonly',width=30); vh_vendor_cb.pack(side='left',padx=6)
ttk.Label(vh_top,text='Show:').pack(side='left',padx=(10,0))
vh_type_cb=ttk.Combobox(vh_top,textvariable=vh_type_var,state='readonly',width=10,values=['ALL','CREDIT','CASH','PAYMENT']); vh_type_cb.pack(side='left',padx=6)
vh_cols=('date','vendor','type','grn','invoice','mode','ref','amount','note')
vh_tv=ttk.Treeview(vh_f,columns=vh_cols,show='headings',height=9)
for k,l,w in [('date','Date',85),('vendor','Vendor',170),('type','Type',80),('grn','GRN No',85),('invoice','Invoice',100),('mode','Paid By',95),('ref','UPI / UTR / Ref',160),('amount','Amount',110),('note','Remarks',200)]:
    vh_tv.heading(k,text=l); vh_tv.column(k,width=w,anchor='e' if k=='amount' else 'center' if k in ('type','grn','mode','date') else 'w')
vh_tv.tag_configure('CASH',background='#ecfdf5'); vh_tv.tag_configure('PAYMENT',background='#eff6ff'); vh_tv.tag_configure('total',background='#dbeafe',font=('Segoe UI',10,'bold'))
vh_sc=ttk.Scrollbar(vh_f,orient='vertical',command=vh_tv.yview); vh_tv.configure(yscrollcommand=vh_sc.set)
vh_sum=tk.Label(vh_f,text='',font=('Segoe UI',10,'bold'),fg='#0f766e',anchor='w'); vh_sum.pack(side='bottom',fill='x')
vh_sc.pack(side='right',fill='y'); vh_tv.pack(fill='both',expand=True)
def refresh_vendor_history(*_):
    names=[r[0] for r in conn.execute('SELECT name FROM suppliers ORDER BY name')]
    vh_vendor_cb['values']=['ALL VENDORS']+names
    v=vh_vendor_var.get()
    if v!='ALL VENDORS' and v not in names: v='ALL VENDORS'; vh_vendor_var.set(v)
    vendor=None if v=='ALL VENDORS' else v; flt=vh_type_var.get()
    vh_tv.delete(*vh_tv.get_children())
    tot={'CREDIT':0.0,'CASH':0.0,'PAYMENT':0.0}; n=0
    for r in vendor_history_rows(vendor):
        if flt!='ALL' and r[2]!=flt: continue
        tot[r[2]]=tot.get(r[2],0.0)+r[7]; n+=1
        vh_tv.insert('','end',values=(r[0],r[1],r[2],r[3],r[4],r[5],r[6],f'\u20b9{r[7]:,.2f}',r[8]),tags=(r[2],))
    purchases_all=tot['CREDIT']+tot['CASH']
    txt=f"{n} entries  |  Credit: \u20b9{tot['CREDIT']:,.2f}  |  Cash: \u20b9{tot['CASH']:,.2f}  |  Total Purchases: \u20b9{purchases_all:,.2f}  |  Payments: \u20b9{tot['PAYMENT']:,.2f}"
    if vendor:
        try: txt+=f"  |  Outstanding: \u20b9{vendor_outstanding(vendor):,.2f}"
        except Exception: pass
    vh_sum.config(text=txt)
def _vh_on_vendor_select(_=None):
    s=vtv.selection()
    if not s: return
    vals=vtv.item(s[0],'values')
    if not str(vals[0]).strip(): return
    vh_vendor_var.set(vals[1]); refresh_vendor_history()
vtv.bind('<<TreeviewSelect>>',_vh_on_vendor_select)
vh_vendor_cb.bind('<<ComboboxSelected>>',refresh_vendor_history); vh_type_cb.bind('<<ComboboxSelected>>',refresh_vendor_history)
ttk.Button(vh_top,text='REFRESH HISTORY',command=refresh_vendor_history).pack(side='left',padx=10)
ttk.Label(vh_top,text='(click a vendor row above to see only that vendor)').pack(side='left')
_orig_refresh_vendors=refresh_vendors
def refresh_vendors():
    _orig_refresh_vendors()
    try: refresh_vendor_history()
    except Exception as _e: print('Vendor history refresh:',_e)
refresh_vendor_history()



# ---------- Built-in XLSX reader (no openpyxl required) ----------
def _xlsx_rows(path, sheet_name=None, max_rows=None):
    """Read .xlsx/.xlsm using Python stdlib only. Returns (sheet_names, selected_rows)."""
    import zipfile, xml.etree.ElementTree as ET, posixpath
    NS='http://schemas.openxmlformats.org/spreadsheetml/2006/main'
    RNS='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
    with zipfile.ZipFile(path,'r') as z:
        wb=ET.fromstring(z.read('xl/workbook.xml'))
        rels=ET.fromstring(z.read('xl/_rels/workbook.xml.rels'))
        relmap={r.attrib.get('Id'):r.attrib.get('Target') for r in rels}
        sheets=[]
        for sh in wb.find('{%s}sheets'%NS):
            name=sh.attrib.get('name','')
            rid=sh.attrib.get('{%s}id'%RNS)
            target=relmap.get(rid,'')
            if target.startswith('/'): target=target.lstrip('/')
            elif not target.startswith('xl/'): target='xl/'+target.lstrip('/')
            sheets.append((name,target))
        names=[x[0] for x in sheets]
        if sheet_name is None: return names, []
        target=dict(sheets).get(sheet_name)
        if not target: raise ValueError('Sheet not found: '+sheet_name)
        shared=[]
        if 'xl/sharedStrings.xml' in z.namelist():
            ss=ET.fromstring(z.read('xl/sharedStrings.xml'))
            for si in ss:
                shared.append(''.join(t.text or '' for t in si.iter('{%s}t'%NS)))
        root=ET.fromstring(z.read(target))
        rows=[]
        for row in root.findall('.//{%s}row'%NS):
            vals=[]; bycol={}
            for c in row.findall('{%s}c'%NS):
                ref=c.attrib.get('r','A1'); col=''.join(ch for ch in ref if ch.isalpha())
                n=0
                for ch in col.upper(): n=n*26+(ord(ch)-64)
                idx=max(0,n-1); typ=c.attrib.get('t'); v=c.find('{%s}v'%NS)
                val='' if v is None else v.text
                if typ=='s' and val not in (None,''):
                    try: val=shared[int(val)]
                    except Exception: pass
                elif typ=='inlineStr':
                    val=''.join(t.text or '' for t in c.iter('{%s}t'%NS))
                elif typ=='b': val='TRUE' if val=='1' else 'FALSE'
                while len(vals)<=idx: vals.append('')
                vals[idx]=val
            rows.append(vals)
            if max_rows and len(rows)>=max_rows: break
        return names, rows

def _xlsx_sheet_names(path):
    return _xlsx_rows(path,None)[0]

# ---------- Excel Import (data-safe) ----------
# Imports old Excel data without deleting existing database records.
f=ttk.Frame(nb,style='Color.TFrame'); nb.add(f,text='Excel Import')
imp_top=tk.Frame(f,bg='#0f766e',height=58); imp_top.pack(fill='x',padx=10,pady=(10,4)); imp_top.pack_propagate(False)
tk.Label(imp_top,text='EXCEL IMPORT',font=('Segoe UI',16,'bold'),bg='#0f766e',fg='white').pack(side='left',padx=18,pady=10)
tk.Label(imp_top,text='Import Excel data safely — closing-stock baseline keeps history without double-counting old transactions',font=('Segoe UI',9),bg='#0f766e',fg='#ccfbf1').pack(side='left',padx=4)
imp_form=ttk.Frame(f,style='Color.TFrame'); imp_form.pack(fill='x',padx=12,pady=8)
imp_path=tk.StringVar(); imp_sheet=tk.StringVar(); imp_mode=tk.StringVar(value='Purchase History'); imp_ptype=tk.StringVar(value='CREDIT'); imp_ledger=tk.BooleanVar(value=True); imp_opening_date=tk.StringVar(value=today())

ttk.Label(imp_form,text='Excel File').grid(row=0,column=0,padx=5,pady=4,sticky='e')
tk.Entry(imp_form,textvariable=imp_path,width=62).grid(row=0,column=1,columnspan=3,padx=5,pady=4,sticky='w')

def imp_choose_file():
    p=filedialog.askopenfilename(title='Select Excel File',filetypes=[('Excel files','*.xlsx *.xlsm'),('All files','*.*')])
    if not p:return
    imp_path.set(p); imp_load_sheets()

def imp_load_sheets():
    try:
        vals=_xlsx_sheet_names(imp_path.get().strip()); imp_sheet_cb['values']=vals
        if vals: imp_sheet.set(vals[0]); imp_preview()
    except Exception as ex:
        messagebox.showerror('Excel Import',f'Could not open Excel file.\n\n{ex}')

ttk.Button(imp_form,text='BROWSE',command=imp_choose_file).grid(row=0,column=4,padx=5,pady=4)
ttk.Label(imp_form,text='Sheet').grid(row=1,column=0,padx=5,pady=4,sticky='e')
imp_sheet_cb=ttk.Combobox(imp_form,textvariable=imp_sheet,state='readonly',width=28); imp_sheet_cb.grid(row=1,column=1,padx=5,pady=4,sticky='w')
ttk.Label(imp_form,text='Import As').grid(row=1,column=2,padx=5,pady=4,sticky='e')
mode_cb=ttk.Combobox(imp_form,textvariable=imp_mode,state='readonly',width=24,values=['Purchase History','Item Master','Opening Stock','Department Stock / Issues'])
mode_cb.grid(row=1,column=3,padx=5,pady=4,sticky='w')
imp_ptype_label=ttk.Label(imp_form,text='Purchase Type')
imp_ptype_label.grid(row=2,column=0,padx=5,pady=4,sticky='e')
imp_ptype_cb=ttk.Combobox(imp_form,textvariable=imp_ptype,state='readonly',width=14,values=['CREDIT','CASH'])
imp_ptype_cb.grid(row=2,column=1,padx=5,pady=4,sticky='w')
imp_ledger_cb=tk.Checkbutton(imp_form,text='Update Vendor Purchase Ledger',variable=imp_ledger,bg='#f7f9fc')
imp_ledger_cb.grid(row=2,column=2,columnspan=2,padx=5,pady=4,sticky='w')
imp_opening_date_label=ttk.Label(imp_form,text='Opening Stock Date')
imp_opening_date_entry=ttk.Entry(imp_form,textvariable=imp_opening_date,width=14)
imp_opening_date_label.grid(row=2,column=4,padx=(10,3),pady=4,sticky='e')
imp_opening_date_entry.grid(row=2,column=5,padx=3,pady=4,sticky='w')
imp_baseline=tk.BooleanVar(value=True)
imp_baseline_cb=tk.Checkbutton(imp_form,text='Use Excel as CURRENT STOCK baseline',variable=imp_baseline,bg='#f7f9fc')
imp_baseline_cb.grid(row=3,column=4,columnspan=2,padx=5,pady=4,sticky='w')
ttk.Button(imp_form,text='PREVIEW',command=lambda:imp_preview()).grid(row=2,column=6,padx=5,pady=4)

def imp_update_purchase_controls(*args):
    # Purchase Type and Vendor Purchase Ledger apply only to Purchase History imports.
    # Opening Stock is existing stock, not a purchase, so these controls stay hidden.
    mode=imp_mode.get().strip()
    if mode == 'Purchase History':
        imp_ptype_label.grid(); imp_ptype_cb.grid(); imp_ledger_cb.grid()
    else:
        imp_ptype_label.grid_remove(); imp_ptype_cb.grid_remove(); imp_ledger_cb.grid_remove()
    if mode == 'Opening Stock':
        imp_opening_date_label.grid(); imp_opening_date_entry.grid(); imp_baseline_cb.grid()
    else:
        imp_opening_date_label.grid_remove(); imp_opening_date_entry.grid_remove(); imp_baseline_cb.grid_remove()

imp_mode.trace_add('write', imp_update_purchase_controls)
imp_update_purchase_controls()
ttk.Button(imp_form,text='IMPORT SELECTED SHEET',command=lambda:imp_run(),style='Save.TButton').grid(row=3,column=1,columnspan=3,padx=5,pady=7)

tk.Label(f,text='Excel Preview — select a row to EDIT or DELETE before import',font=('Segoe UI',10,'bold'),bg='#f7f9fc',fg='#20364d').pack(anchor='w',padx=14)
imp_preview_frame=tk.Frame(f,bg='#f7f9fc')
imp_preview_frame.pack(fill='both',expand=True,padx=12,pady=4)
imp_preview_tv=ttk.Treeview(imp_preview_frame,show='headings',height=13)
imp_preview_tv.pack(side='left',fill='both',expand=True)
imp_preview_scroll=ttk.Scrollbar(imp_preview_frame,orient='vertical',command=imp_preview_tv.yview)
imp_preview_scroll.pack(side='right',fill='y')
imp_preview_tv.configure(yscrollcommand=imp_preview_scroll.set)
imp_edit_bar=ttk.Frame(f,style='Color.TFrame'); imp_edit_bar.pack(fill='x',padx=12,pady=4)
imp_edit_rows=[]
imp_edit_headers=[]
imp_edit_source_key=''

def imp_edit_selected():
    sel=imp_preview_tv.selection()
    if not sel: return messagebox.showwarning('Excel Edit','Select an Excel row first.')
    iid=sel[0]
    try: idx=int(iid)
    except Exception: return
    if idx<0 or idx>=len(imp_edit_rows): return
    row=list(imp_edit_rows[idx])
    win=tk.Toplevel(root); win.title('Edit Excel Row'); win.transient(root); win.grab_set(); win.geometry('620x620')
    canvas=tk.Canvas(win,highlightthickness=0); frm=tk.Frame(canvas); sb=ttk.Scrollbar(win,orient='vertical',command=canvas.yview); canvas.configure(yscrollcommand=sb.set)
    canvas.pack(side='left',fill='both',expand=True); sb.pack(side='right',fill='y'); canvas.create_window((0,0),window=frm,anchor='nw'); frm.bind('<Configure>',lambda e:canvas.configure(scrollregion=canvas.bbox('all')))
    vars=[]
    date_cols={i for i,h in enumerate(imp_edit_headers) if any(k in str(h).strip().lower() for k in ('date','expiry'))}
    for i,h in enumerate(imp_edit_headers):
        ttk.Label(frm,text=h or f'Column {i+1}').grid(row=i,column=0,padx=8,pady=4,sticky='e')
        v=tk.StringVar(value=_imp_date(row[i]) if i in date_cols and i<len(row) and row[i] not in (None,'') else (str(row[i]) if i<len(row) and row[i] is not None else ''))
        ttk.Entry(frm,textvariable=v,width=42).grid(row=i,column=1,padx=8,pady=4,sticky='w'); vars.append(v)
    def save_row():
        imp_edit_rows[idx]=[v.get().strip() for v in vars]; win.destroy(); imp_render_preview()
    ttk.Button(frm,text='SAVE CHANGES',command=save_row,style='Save.TButton').grid(row=len(imp_edit_headers),column=0,columnspan=2,pady=12)

@_needs_admin('Delete an imported Excel row')
def imp_delete_selected():
    sel=imp_preview_tv.selection()
    if not sel: return messagebox.showwarning('Excel Delete','Select an Excel row first.')
    idxs=sorted([int(x) for x in sel if str(x).isdigit()],reverse=True)
    if not idxs:return
    if not messagebox.askyesno('Delete Excel Row',f'Delete {len(idxs)} selected row(s) from the import list?\n\nThe original Excel file will NOT be changed.'): return
    for idx in idxs:
        if 0<=idx<len(imp_edit_rows): imp_edit_rows.pop(idx)
    imp_render_preview()

def imp_render_preview():
    imp_preview_tv.delete(*imp_preview_tv.get_children())
    if not imp_edit_headers:return
    cols=imp_edit_headers[:25]
    imp_preview_tv['columns']=[f'c{i}' for i in range(len(cols))]
    for i,h in enumerate(cols): imp_preview_tv.heading(f'c{i}',text=h or f'Column {i+1}'); imp_preview_tv.column(f'c{i}',width=110,anchor='w')
    date_cols={i for i,h in enumerate(cols) if any(k in str(h).strip().lower() for k in ('date','expiry'))}
    for idx,r in enumerate(imp_edit_rows):
        vals=[]
        for i in range(len(cols)):
            v=r[i] if i<len(r) else ''
            vals.append(_imp_date(v) if i in date_cols and v not in (None,'') else v)
        imp_preview_tv.insert('','end',iid=str(idx),values=vals)
    imp_status.set(f'Sheet: {imp_sheet.get()} | Columns: {len(imp_edit_headers)} | Editable rows: {len(imp_edit_rows)} | Mode: {imp_mode.get()}')

ttk.Button(imp_edit_bar,text='EDIT SELECTED',command=imp_edit_selected).pack(side='left',padx=4)
ttk.Button(imp_edit_bar,text='DELETE SELECTED',command=imp_delete_selected).pack(side='left',padx=4)
tk.Label(imp_edit_bar,text='Edit/Delete changes apply only to this import list; original Excel file stays unchanged.',bg='#f7f9fc',fg='#666').pack(side='left',padx=10)
imp_status=tk.StringVar(value='Select an Excel file and sheet. Existing database records will not be deleted.')
tk.Label(f,textvariable=imp_status,bg='#f7f9fc',fg='#0f766e',font=('Segoe UI',9,'bold')).pack(anchor='w',padx=14,pady=4)

def _imp_headers(ws):
    rows=ws.iter_rows(min_row=1,max_row=1,values_only=True)
    return [str(x).strip() if x is not None else '' for x in next(rows,())]

def _imp_col(headers,*names):
    low={str(h).strip().lower():i for i,h in enumerate(headers)}
    for n in names:
        key=str(n).strip().lower()
        if key in low:return low[key]
    for i,h in enumerate(headers):
        hl=str(h).strip().lower()
        if hl and any(str(n).strip().lower() in hl for n in names): return i
    # Old purchase sheets sometimes leave QTY/QUANTITY header blank.
    if any(str(n).strip().upper() in ('QTY','QUANTITY','STOCK') for n in names):
        try:
            ui=next(i for i,h in enumerate(headers) if str(h).strip().upper()=='UOM')
            for j in range(ui+1,len(headers)):
                if str(headers[j]).strip()=='' : return j
        except StopIteration: pass
    return None

def _imp_num(v,default=0.0):
    try:
        if v is None or str(v).strip()=='': return default
        return float(str(v).replace(',','').replace('₹','').strip())
    except Exception:return default

def _imp_date(v):
    if v is None:return ''
    if isinstance(v,datetime):return v.strftime('%Y-%m-%d')
    # Excel stores dates as serial numbers in many old workbooks.
    try:
        if isinstance(v,(int,float)) and 1 <= float(v) <= 80000:
            return (datetime(1899,12,30)+timedelta(days=float(v))).strftime('%Y-%m-%d')
    except Exception: pass
    s=str(v).strip()
    # Built-in XLSX reader returns cell values as strings. Excel date cells
    # can therefore arrive here as serial strings such as '46319' or '46319.0'.
    # Convert those serials to real dates before displaying/importing them.
    try:
        if s:
            serial=float(s)
            if 1 <= serial <= 80000 and serial.is_integer():
                return (datetime(1899,12,30)+timedelta(days=int(serial))).strftime('%Y-%m-%d')
    except Exception:
        pass
    for fmt in ('%Y-%m-%d','%d-%m-%Y','%d/%m/%Y','%m/%d/%Y'):
        try:return datetime.strptime(s,fmt).strftime('%Y-%m-%d')
        except Exception:pass
    return s[:10]

def _imp_uom(v):
    x=str(v or '').strip().upper()
    mp={'K':'KG','KG':'KG','G':'G','GM':'G','GRAM':'G','LTR':'LTR','L':'LTR','ML':'ML','PCS':'PCS','PC':'PCS','NOS':'NOS','NO':'NOS','PK':'PKT','PACKET':'PKT','PKT':'PKT','BOX':'BOX','BTL':'BTL','BOTTLE':'BTL','BAG':'BAG','JAR':'JAR','TIN':'TIN','CAN':'CAN','TRAY':'TRAY','SET':'SET','SACHET':'SACHET','CUP':'CUP','CASE':'BOX'}
    return mp.get(x,x or 'NOS')

def _imp_tax_rate(headers,row,amount):
    if amount<=0:return 0.0
    tax=0.0
    for i,h in enumerate(headers):
        hs=str(h).strip()
        try: hv=float(hs)
        except Exception: continue
        if 0<hv<=1 and row[i] is not None:
            tax += _imp_num(row[i])
    return round((tax/amount)*100,2) if tax else 0.0

def imp_preview():
    global imp_edit_rows, imp_edit_headers, imp_edit_source_key
    p=imp_path.get().strip(); sh=imp_sheet.get().strip()
    if not p or not sh:return
    try:
        names,raw=_xlsx_rows(p,sh); imp_edit_headers=[str(x).strip() if x is not None else '' for x in (raw[0] if raw else [])]; imp_edit_rows=[list(r) for r in raw[1:]]
        imp_edit_source_key=p+'|'+sh+'|'+imp_mode.get()
        imp_render_preview()
    except Exception as ex: messagebox.showerror('Excel Preview',str(ex))

def imp_run():
    p=imp_path.get().strip(); sh=imp_sheet.get().strip(); mode=imp_mode.get().strip()
    if not p or not sh:return messagebox.showwarning('Excel Import','Select an Excel file and sheet first.')
    if not messagebox.askyesno('Confirm Import',f'Import sheet "{sh}" as {mode}?\n\nExisting database records will NOT be deleted.\nA database backup will be created before import.'):
        return
    try:
        stamp=datetime.now().strftime('%Y%m%d_%H%M%S'); shutil.copy2(DB,BACKUP_DIR/f'inventory_before_excel_import_{stamp}.db')
        headers=list(imp_edit_headers); all_rows=[list(r) for r in imp_edit_rows]
        if not headers: raise ValueError('Preview the Excel sheet first.')
        if mode=='Purchase History':
            ci_date=_imp_col(headers,'DATE'); ci_inv=_imp_col(headers,'INV.NO','INVOICE'); ci_vendor=_imp_col(headers,'VENDOR NAME','VENDOR'); ci_item=_imp_col(headers,'ITEM NAME','ITEM'); ci_cat=_imp_col(headers,'CATEGORY'); ci_brand=_imp_col(headers,'BRAND'); ci_uom=_imp_col(headers,'UOM'); ci_qty=_imp_col(headers,'QTY','QUANTITY',' '); ci_rate=_imp_col(headers,'PRICE','RATE'); ci_amount=_imp_col(headers,'AMOUNT','VALUE'); ci_exp=_imp_col(headers,'EXPIRY DATE','EXPIRED DATE','EXPIRY')
            if ci_item is None or ci_qty is None or ci_rate is None: raise ValueError('Purchase History requires ITEM NAME, QTY and PRICE columns.')
            imported=0; skipped=0
            for r in all_rows:
                item=str(r[ci_item] or '').strip()
                if not item: skipped+=1; continue
                dt=_imp_date(r[ci_date]) if ci_date is not None else today(); exp=_imp_date(r[ci_exp]) if ci_exp is not None and r[ci_exp] not in (None,'') else ''; inv=str(r[ci_inv] or '').strip() if ci_inv is not None else f'EXCEL-{stamp}'
                vendor=str(r[ci_vendor] or 'Imported Vendor').strip() if ci_vendor is not None else 'Imported Vendor'; cat=str(r[ci_cat] or '').strip() if ci_cat is not None else ''; brand=str(r[ci_brand] or '').strip() if ci_brand is not None else ''
                uom=_imp_uom(r[ci_uom]) if ci_uom is not None else 'NOS'; qty=_imp_num(r[ci_qty]); rate=_imp_num(r[ci_rate]); amount=_imp_num(r[ci_amount]) if ci_amount is not None else qty*rate
                if qty<=0: skipped+=1; continue
                # Existing item is preserved; new items are created from the Excel line.
                if not conn.execute('SELECT 1 FROM items WHERE lower(trim(name))=lower(trim(?))',(item,)).fetchone():
                    if cat and cat.strip().upper()!='UNCATEGORIZED' and not conn.execute('SELECT 1 FROM categories WHERE lower(trim(name))=lower(trim(?))',(cat,)).fetchone(): conn.execute('INSERT INTO categories(name) VALUES(?)',(cat,))
                    conn.execute('INSERT OR IGNORE INTO items(name,department,brand,category,pack_size,pack_qty,uom,unit,gst,min_stock,min_stock_unit) VALUES(?,?,?,?,?,?,?,?,?,?,?)',(item,'',brand,cat,uom,1,uom,uom,_imp_tax_rate(headers,r,amount),0,uom))
                conn.execute('INSERT OR IGNORE INTO suppliers(name,phone,opening_balance) VALUES(?,?,0)',(vendor,''))
                gst=_imp_tax_rate(headers,r,amount)
                conn.execute('INSERT INTO purchases(dt,supplier,invoice,item,brand,category,pack_size,pack_qty,uom,qty,rate,gst,expiry_date,purchase_type,purchase_department,direct_issue) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',(dt,vendor,inv,item,brand,cat,uom,1,uom,qty,rate,gst,exp,imp_ptype.get().upper(),'','NO'))
                imported+=1
            if imp_ledger.get(): sync_purchase_types_and_vendor_transactions()
            conn.commit(); refresh_items(); refresh_vendors(); refresh_purchase_dropdowns(); refresh_purchase_table(); stock(); show_report(); dashboard(); messagebox.showinfo('Excel Import',f'Purchase import completed.\n\nImported: {imported}\nSkipped: {skipped}\nBackup: {BACKUP_DIR / ("inventory_before_excel_import_"+stamp+".db")}')
        elif mode=='Item Master':
            ci_item=_imp_col(headers,'ITEM NAME','ITEM','NAME'); ci_brand=_imp_col(headers,'BRAND'); ci_cat=_imp_col(headers,'CATEGORY'); ci_uom=_imp_col(headers,'UOM','UNIT'); ci_gst=_imp_col(headers,'GST','GST %');
            if ci_item is None: raise ValueError('Item Master requires ITEM NAME / ITEM / NAME.')
            added=0; updated=0; skipped=0
            for r in all_rows:
                item=str(r[ci_item] or '').strip()
                if not item: skipped+=1; continue
                cat=str(r[ci_cat] or '').strip() if ci_cat is not None else ''; brand=str(r[ci_brand] or '').strip() if ci_brand is not None else ''; uom=_imp_uom(r[ci_uom]) if ci_uom is not None and str(r[ci_uom] or '').strip() else ''; gst=_imp_num(r[ci_gst]) if ci_gst is not None else 0
                if cat and cat.strip().upper()!='UNCATEGORIZED' and not conn.execute('SELECT 1 FROM categories WHERE lower(trim(name))=lower(trim(?))',(cat,)).fetchone(): conn.execute('INSERT INTO categories(name) VALUES(?)',(cat,))
                old=conn.execute('SELECT id FROM items WHERE lower(trim(name))=lower(trim(?))',(item,)).fetchone()
                if old: updated+=1
                else:
                    conn.execute('INSERT INTO items(name,department,brand,category,pack_size,pack_qty,pack_capacity_uom,uom,unit,gst,min_stock,min_stock_unit) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',(item,'',brand,cat,'',1,uom,uom,gst,0,uom)); added+=1
            conn.commit(); refresh_items(); refresh_item_lists(); refresh_purchase_dropdowns(); dashboard(); messagebox.showinfo('Excel Import',f'Item Master import completed.\n\nNew items: {added}\nExisting items left unchanged: {updated}\nSkipped: {skipped}')
        elif mode=='Opening Stock':
            # Opening Stock has NO vendor. It represents stock already on hand.
            # Support both the newer pack-based Excel layout and the older simple UOM/Qty layout.
            # For Opening Stock, DATE must mean the actual opening-stock date.
            # Do not let the generic word DATE accidentally match EXPIRY/EXPIRED DATE.
            exact_date_cols={str(h).strip().upper():i for i,h in enumerate(headers)}
            ci_date=next((exact_date_cols[k] for k in ('OPENING STOCK DATE','OPENING DATE','DATE') if k in exact_date_cols),None)
            ci_item=_imp_col(headers,'ITEM NAME','ITEMS NAME','ITEM'); ci_brand=_imp_col(headers,'BRAND'); ci_cat=_imp_col(headers,'ITEM CATEGORY','CATEGORY'); ci_pack_type=_imp_col(headers,'PACK TYPE','PURCHASE UNIT'); ci_pack_size=_imp_col(headers,'PACK SIZE','PACK CAPACITY','CAPACITY','PACK'); ci_pack_uom=_imp_col(headers,'PACK SIZE UOM','PACK CAPACITY UOM','CAPACITY UOM'); ci_uom=_imp_col(headers,'STOCK UOM','UOM','UNIT'); ci_qty=_imp_col(headers,'QTY (PACKS)','QTY','QUANTITY','STOCK'); ci_rate=_imp_col(headers,'RATE / PACK','PRICE','RATE'); ci_gst=_imp_col(headers,'GST','GST %'); ci_exp=_imp_col(headers,'EXPIRY DATE','EXPIRY','EXPIRED DATE')
            if ci_item is None or ci_qty is None: raise ValueError('Opening Stock requires ITEM and QTY/QUANTITY/STOCK.')
            # The screen date is the default for the whole import when the Excel sheet
            # has no dedicated DATE/OPENING DATE column.
            fallback_dt=_imp_date(imp_opening_date.get().strip())
            if not fallback_dt or not parse_date(fallback_dt):
                raise ValueError('Opening Stock Date is required. Use date format YYYY-MM-DD.')
            n=0
            # IMPORTANT: This Excel sheet is the authoritative Opening Stock list.
            # Remove only existing Opening Stock rows for items present in this import
            # before inserting the Excel rows. Purchase, Issue, Wastage and Item Master
            # history are NOT deleted. This prevents old/test opening lots from being
            # added again and causing the Current Stock value to differ from Excel.
            import_items=[]
            seen_import_items=set()
            for _r in all_rows:
                _item=str(_r[ci_item] or '').strip() if ci_item is not None else ''
                _key=_item.casefold()
                if _item and _key not in seen_import_items:
                    seen_import_items.add(_key); import_items.append(_item)
            # Capture the transaction IDs that already exist BEFORE this snapshot import.
            # The imported Excel closing stock becomes the new starting snapshot.
            # Older purchases/issues/wastage remain in history but must never be applied
            # again to this snapshot. Only transactions created AFTER the import are used.
            snapshot_cutoffs={}
            for _item in import_items:
                _oq=conn.execute("SELECT COALESCE(MAX(id),0) FROM opening_stock WHERE lower(trim(item))=lower(trim(?))",(_item,)).fetchone()[0]
                _pq=conn.execute("SELECT COALESCE(MAX(id),0) FROM purchases WHERE lower(trim(item))=lower(trim(?))",(_item,)).fetchone()[0]
                _iq=conn.execute("SELECT COALESCE(MAX(id),0) FROM issues WHERE lower(trim(item))=lower(trim(?))",(_item,)).fetchone()[0]
                _wq=conn.execute("SELECT COALESCE(MAX(id),0) FROM wastage WHERE lower(trim(item))=lower(trim(?))",(_item,)).fetchone()[0]
                snapshot_cutoffs[_item.casefold()]=(_oq,_pq,_iq,_wq)
                conn.execute("DELETE FROM opening_stock WHERE lower(trim(item))=lower(trim(?))", (_item,))
            for r in all_rows:
                item=str(r[ci_item] or '').strip(); qty=_imp_num(r[ci_qty])
                if not item or qty<=0: continue
                cat=str(r[ci_cat] or '').strip() if ci_cat is not None else ''
                brand=str(r[ci_brand] or '').strip() if ci_brand is not None else ''
                pack_type=str(r[ci_pack_type] or '').strip().upper() if ci_pack_type is not None else ''
                pack_size=_imp_num(r[ci_pack_size]) if ci_pack_size is not None and str(r[ci_pack_size] or '').strip() else 0.0
                pack_uom=_imp_uom(r[ci_pack_uom]) if ci_pack_uom is not None and str(r[ci_pack_uom] or '').strip() else ''
                uom=_imp_uom(r[ci_uom]) if ci_uom is not None and str(r[ci_uom] or '').strip() else ''
                rate=_imp_num(r[ci_rate]) if ci_rate is not None and str(r[ci_rate] or '').strip() else 0.0
                gst=_imp_num(r[ci_gst]) if ci_gst is not None and str(r[ci_gst] or '').strip() else 0.0
                dt=_imp_date(r[ci_date]) if ci_date is not None and r[ci_date] not in (None,'') else fallback_dt
                if not dt or not parse_date(dt):
                    raise ValueError('Opening Stock Date is required. Use date format YYYY-MM-DD.')
                exp=_imp_date(r[ci_exp]) if ci_exp is not None and r[ci_exp] not in (None,'') else ''
                # Keep Excel values authoritative.  Do not build SQL from Excel text.
                # Category is optional: blank Excel category stays blank and is never inserted.
                if cat:
                    cat_exists=conn.execute("SELECT 1 FROM categories WHERE lower(trim(name))=lower(trim(?)) LIMIT 1", (cat,)).fetchone()
                    if not cat_exists:
                        conn.execute("INSERT INTO categories(name) VALUES (?)", (cat,))

                existing=conn.execute("SELECT id FROM items WHERE lower(trim(name))=lower(trim(?)) LIMIT 1", (item,)).fetchone()
                if existing:
                    conn.execute("UPDATE items SET brand=?, category=?, pack_size=?, pack_qty=?, pack_capacity_uom=?, uom=?, unit=?, gst=? WHERE id=?", (brand,cat,pack_type,pack_size,pack_uom,uom,uom,gst,int(existing[0])))
                else:
                    conn.execute("INSERT INTO items (name,department,brand,category,pack_size,pack_qty,pack_capacity_uom,uom,unit,gst,min_stock,min_stock_unit) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", (item,'',brand,cat,pack_type,pack_size,pack_uom,uom,uom,gst,0,uom))

                # Excel rows are authoritative for the imported items.
                # Existing Opening Stock rows for these items were cleared once above.
                conn.execute("INSERT INTO opening_stock (dt,item,brand,category,pack_size,pack_qty,pack_capacity_uom,uom,qty,unit,rate,gst,expiry_date) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", (dt,item,brand,cat,pack_type,pack_size,pack_uom,uom,qty,uom,rate,gst,exp))
                if imp_baseline.get():
                    _cut=snapshot_cutoffs.get(item.casefold(),(0,0,0,0))
                    conn.execute("INSERT INTO stock_baselines(item,baseline_dt,opening_cutoff_id,purchase_cutoff_id,issue_cutoff_id,wastage_cutoff_id) VALUES(?,?,?,?,?,?) ON CONFLICT(item) DO UPDATE SET baseline_dt=excluded.baseline_dt,opening_cutoff_id=excluded.opening_cutoff_id,purchase_cutoff_id=excluded.purchase_cutoff_id,issue_cutoff_id=excluded.issue_cutoff_id,wastage_cutoff_id=excluded.wastage_cutoff_id",(item,dt,*_cut))
                else:
                    conn.execute("DELETE FROM stock_baselines WHERE lower(trim(item))=lower(trim(?))",(item,))
                n += 1
            conn.commit()
            # Refresh only after a successful commit.  A display/report query must never roll back a valid import.
            try: refresh_opening()
            except Exception: pass
            try: refresh_items()
            except Exception: pass
            try: stock()
            except Exception: pass
            try: show_report()
            except Exception: pass
            messagebox.showinfo('Excel Import',f'Opening Stock import completed.\n\nImported records: {n}')
        else:
            raise ValueError('Department Stock / Issues import requires a manual column mapping because department sheets in different Excel files can have different layouts. Use Opening Stock or Purchase History for automatic import.')
    except Exception as ex:
        try: conn.rollback()
        except Exception: pass
        messagebox.showerror('Excel Import Error',str(ex))

imp_sheet_cb.bind('<<ComboboxSelected>>',lambda e:imp_preview())
mode_cb.bind('<<ComboboxSelected>>',lambda e:imp_preview())

# Items
f=ttk.Frame(nb,style='Color.TFrame'); nb.add(f,text='Item Master'); banner=tk.Frame(f,bg='#7c3aed',height=58); banner.pack(fill='x',padx=10,pady=(10,4)); banner.pack_propagate(False); tk.Label(banner,text='ITEM MASTER',font=('Segoe UI',16,'bold'),bg='#7c3aed',fg='white').pack(side='left',padx=18,pady=10); tk.Label(banner,text='Items, brands, categories, packing, UOM, GST and minimum stock',font=('Segoe UI',9),bg='#7c3aed',fg='#ede9fe').pack(side='left',padx=4); form=ttk.Frame(f,style='Color.TFrame'); form.pack(pady=8)
fields=['name','brand','category','pack_size','pack_qty','uom','gst','min_stock']; ITEM_MASTER_FIELDS=tuple(fields); labels=['Item Name','Item Brand','Item Category','Purchase UOM','Conversion Qty','Stock UOM','GST %','Minimum Stock Qty']; es={}
pack_sizes=['LOOSE','KG','G','LTR','ML','PCS','NOS','BTL','PKT','BOX','BAG','JAR','TIN','CAN','TRAY','SET','SACHET','CUP']
pack_capacity_values=['1','2','5','10','15','20','25','30','40','50','60','75','100','250','500','750','900','1000']
uoms=['KG','G','LTR','ML','PCS','NOS','BTL','CASE']
for i,(k,l) in enumerate(zip(fields,labels)):
    ttk.Label(form,text=l).grid(row=i,column=0,padx=6,pady=3)
    if k=='category': e=ttk.Combobox(form,width=31,state='normal')
    elif k=='pack_size': e=ttk.Combobox(form,width=31,values=pack_sizes,state='normal')
    elif k=='uom': e=ttk.Combobox(form,width=31,values=uoms,state='normal')
    else: e=ttk.Entry(form,width=34)
    e.grid(row=i,column=1,padx=6,pady=3); es[k]=e

def refresh_item_lists():
    categories=[r[0] for r in conn.execute('SELECT name FROM categories WHERE UPPER(TRIM(name))<>\'UNCATEGORIZED\' ORDER BY name')]
    es['category']['values']=categories
    if es['category'].get() not in categories: es['category'].set('')

refresh_item_lists()
# Reliable type-to-search for Item Category: retain full category list, filter while typing,
# and keep the typed value/caret instead of letting ttk's default class bindings overwrite it.
_item_category_all = []
def _item_category_refresh_all():
    global _item_category_all
    _item_category_all = [str(r[0]) for r in conn.execute("SELECT name FROM categories WHERE UPPER(TRIM(name))<>'UNCATEGORIZED' ORDER BY name")]
    es['category']['values'] = _item_category_all

def _item_category_typeahead(event=None):
    if event and event.keysym in ('Up','Down','Left','Right','Return','Escape','Tab','Shift_L','Shift_R','Control_L','Control_R'):
        return
    typed = es['category'].get()
    if not typed.strip():
        es['category']['values'] = _item_category_all
        return
    matches = [name for name in _item_category_all if typed.casefold() in name.casefold()]
    es['category']['values'] = matches if matches else _item_category_all
    # Do not auto-select a match: user can click the arrow/list or keep typing.

def _item_category_selected(event=None):
    selected = es['category'].get()
    es['category']['values'] = _item_category_all
    es['category'].set(selected)

_item_category_refresh_all()
es['category'].bind('<KeyRelease>', _item_category_typeahead, add='+')
es['category'].bind('<<ComboboxSelected>>', _item_category_selected, add='+')
es['category'].bind('<FocusIn>', lambda e: _item_category_refresh_all(), add='+')
ttk.Label(f,text='UOM guide: Purchase UOM = the unit bought (e.g. KG/PKT); Conversion Qty = stock units per purchase unit (e.g. 1000); Stock UOM = GM/ML/KG. Legacy database fields are retained for compatibility.',font=('Segoe UI',8)).pack(anchor='w',padx=14,pady=(0,4))
ttk.Button(f,text='EDIT CATEGORY FOR SELECTED ITEM',command=lambda: edit_category_for_item((itv.item(itv.selection()[0],'values')[1] if itv.selection() else ''))).pack(anchor='w',padx=10,pady=(0,4))
# Item Master search: explicit Search button plus Enter-to-search.
item_search_row=ttk.Frame(f); item_search_row.pack(fill='x',padx=10,pady=(3,5))
ttk.Label(item_search_row,text='SEARCH ITEM / BRAND / CATEGORY:').pack(side='left',padx=(0,6))
item_search_var=tk.StringVar()
item_search_entry=ttk.Entry(item_search_row,textvariable=item_search_var,width=34)
item_search_entry.pack(side='left',padx=(0,6))
itv=ttk.Treeview(f,columns=('id',)+tuple(fields),show='headings',height=16)
itv.heading('id',text='ID'); itv.column('id',width=55)
for k,l in zip(fields,labels): itv.heading(k,text=l); itv.column(k,width=135)
itv.pack(fill='both',expand=True,padx=8)
sel_item=[None]
def refresh_items():
    query=item_search_var.get().strip().casefold() if 'item_search_var' in globals() else ''
    try:
        globals()['_autocomplete_names_cache'] = [str(r[0]) for r in conn.execute("SELECT name FROM items WHERE name IS NOT NULL AND name<>'' ORDER BY name")]
    except Exception: pass
    itv.delete(*itv.get_children())
    for r in conn.execute("SELECT id,name,COALESCE(brand,''),category,pack_size,COALESCE(pack_qty,1),COALESCE(NULLIF(uom,''),unit),COALESCE(gst,0),COALESCE(min_stock,0) FROM items ORDER BY id DESC"):
        if query and not any(query in str(v or '').casefold() for v in r[1:]):
            continue
        itv.insert('','end',values=r)
def search_item_master(event=None):
    refresh_items()
    children=itv.get_children()
    if children:
        itv.selection_set(children[0]); itv.focus(children[0]); itv.see(children[0])
    elif item_search_var.get().strip():
        messagebox.showinfo('Item Master Search','No matching item, brand or category was found.')
def clear_item_master_search():
    item_search_var.set(''); refresh_items(); item_search_entry.focus_set()
item_search_entry.bind('<Return>',search_item_master)
def edit_item(_=None):
    s=itv.selection()
    if not s:
        messagebox.showwarning('Item Master','Please select an item row first, then click EDIT SELECTED ITEM.')
        return
    v=itv.item(s[0],'values'); sel_item[0]=int(v[0]); refresh_item_lists()
    # NOTE: use ITEM_MASTER_FIELDS (not global 'fields'): Purchase Entry code later re-assigns 'fields'.
    for k,x in zip(ITEM_MASTER_FIELDS,v[1:]): es[k].delete(0,'end'); es[k].insert(0,x)
def save_item():
    """Robust Item Master save; never recreates or deletes the database."""
    try:
        cols={r[1] for r in conn.execute('PRAGMA table_info(items)').fetchall()}
        needed={'department':'TEXT','category':'TEXT','unit':'TEXT','brand':"TEXT DEFAULT ''",'pack_size':"TEXT DEFAULT ''",'pack_qty':'REAL DEFAULT 1','pack_capacity_uom':"TEXT DEFAULT ''",'uom':"TEXT DEFAULT ''",'gst':'REAL DEFAULT 0','min_stock':'REAL DEFAULT 0','min_stock_unit':"TEXT DEFAULT ''"}
        for col,typ in needed.items():
            if col not in cols:
                conn.execute(f'ALTER TABLE items ADD COLUMN {col} {typ}')
        conn.commit()

        name=es['name'].get().strip(); brand=es['brand'].get().strip(); category=es['category'].get().strip(); pack=es['pack_size'].get().strip().upper(); uom=es['uom'].get().strip().upper(); cap_uom=uom; min_unit=uom
        pack_qty_txt=es['pack_qty'].get().strip(); gst_txt=es['gst'].get().strip(); min_txt=es['min_stock'].get().strip()
        if not name:
            messagebox.showwarning('Item Master','Please enter Item Name.'); es['name'].focus_set(); return
        if not category:
            messagebox.showwarning('Item Master','Please select Item Category.'); es['category'].focus_set(); return
        if not pack:
            messagebox.showwarning('Item Master','Please select Pack Type.'); es['pack_size'].focus_set(); return
        if not uom:
            messagebox.showwarning('Item Master','Please select UOM.'); es['uom'].focus_set(); return
        pack_qty=float(pack_qty_txt or 1)
        gst=float(gst_txt or 0); min_stock=float(min_txt or 0)
        if pack_qty<=0: messagebox.showwarning('Item Master','Pack Capacity must be greater than 0.'); return
        if gst<0 or gst>100: messagebox.showwarning('Item Master','GST % must be between 0 and 100.'); return
        if min_stock<0: messagebox.showwarning('Item Master','Minimum Stock cannot be negative.'); return
        if not pack_qty_txt:
            es['pack_qty'].insert(0,'1')

        current_id=sel_item[0]
        dup=conn.execute('SELECT id FROM items WHERE lower(trim(name))=lower(trim(?))',(name,)).fetchone()
        if dup and (not current_id or int(dup[0])!=int(current_id)):
            messagebox.showerror('Item Master',f'Item "{name}" already exists. Select it from the list or edit the existing row.'); return

        if current_id:
            if not admin_approval('Edit an Item in Item Master'): return
            cur=conn.execute("UPDATE items SET name=?,department=?,brand=?,category=?,pack_size=?,pack_qty=?,pack_capacity_uom=?,uom=?,unit=?,gst=?,min_stock=?,min_stock_unit=? WHERE id=?",(name,'',brand,category,pack,pack_qty,cap_uom,uom,uom,gst,min_stock,min_unit,current_id))
            # If the selected row belonged to an old/deleted database record, do not
            # fail verification; create the item as a new row instead.
            if cur.rowcount == 0:
                cur=conn.execute("INSERT INTO items(name,department,brand,category,pack_size,pack_qty,pack_capacity_uom,uom,unit,gst,min_stock,min_stock_unit) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",(name,'',brand,category,pack,pack_qty,cap_uom,uom,uom,gst,min_stock,min_unit))
                saved_id=cur.lastrowid
            else:
                saved_id=current_id
        else:
            cur=conn.execute("INSERT INTO items(name,department,brand,category,pack_size,pack_qty,pack_capacity_uom,uom,unit,gst,min_stock,min_stock_unit) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",(name,'',brand,category,pack,pack_qty,cap_uom,uom,uom,gst,min_stock,min_unit))
            saved_id=cur.lastrowid
        # Keep historical category labels aligned with Item Master; never alter quantities or rates.
        conn.execute("UPDATE purchases SET category=? WHERE LOWER(TRIM(item))=LOWER(TRIM(?))",(category,name))
        try: conn.execute("UPDATE opening_stock SET category=? WHERE LOWER(TRIM(item))=LOWER(TRIM(?))",(category,name))
        except sqlite3.OperationalError: pass
        try: conn.execute("UPDATE po_lines SET category=? WHERE LOWER(TRIM(item))=LOWER(TRIM(?))",(category,name))
        except sqlite3.OperationalError: pass
        conn.commit()
        check=conn.execute('SELECT id,name FROM items WHERE id=?',(saved_id,)).fetchone()
        if not check:
            # Final safety fallback: verify by unique item name before reporting failure.
            check=conn.execute('SELECT id,name FROM items WHERE lower(trim(name))=lower(trim(?))',(name,)).fetchone()
        if not check: raise RuntimeError('Save verification failed: item was not found in the active database.')
        messagebox.showinfo('Item Master',f'ITEM SAVED SUCCESSFULLY\n\n{check[1]}')
        sel_item[0]=None
        for e in es.values():
            try: e.delete(0,'end')
            except Exception: pass
        refresh_item_lists(); refresh_items()
        globals()['_autocomplete_names_cache'] = [str(r[0]) for r in conn.execute("SELECT name FROM items WHERE name IS NOT NULL AND name<>'' ORDER BY name")]
        try: refresh_purchase_dropdowns()
        except Exception: pass
        try: refresh_item_vendor_lists()
        except Exception: pass
        try: dashboard()
        except Exception: pass
    except ValueError:
        try: conn.rollback()
        except Exception: pass
        messagebox.showerror('Item Master','Please enter valid numbers for Pack Capacity, GST % and Minimum Stock Qty.')
    except sqlite3.IntegrityError as ex:
        try: conn.rollback()
        except Exception: pass
        messagebox.showerror('Item Master',f'Item could not be saved.\n\n{ex}')
    except sqlite3.OperationalError as ex:
        try: conn.rollback()
        except Exception: pass
        messagebox.showerror('Item Master',f'Database save error:\n\n{ex}\n\nExisting data was not deleted.')
    except Exception as ex:
        try: conn.rollback()
        except Exception: pass
        messagebox.showerror('Item Master',f'Item could not be saved:\n\n{ex}')

@_needs_admin('Delete an Item from Item Master')
def delete_item():
    s=itv.selection()
    if s and messagebox.askyesno('Delete','Delete selected item?'):
        conn.execute('DELETE FROM items WHERE id=?',(itv.item(s[0],'values')[0],)); conn.commit(); refresh_items()
ttk.Button(item_search_row,text='SEARCH',command=search_item_master).pack(side='left',padx=(0,5))
ttk.Button(item_search_row,text='CLEAR SEARCH',command=clear_item_master_search).pack(side='left')
b=ttk.Frame(f); b.pack(pady=6); ttk.Button(b,text='ADD / SAVE ITEM',command=save_item).pack(side='left',padx=4); ttk.Button(b,text='EDIT SELECTED ITEM',command=edit_item).pack(side='left',padx=4); ttk.Button(b,text='DELETE',command=delete_item).pack(side='left',padx=4); ttk.Button(b,text='CLEAR FORM',command=lambda:([e.delete(0,'end') for e in es.values()],sel_item.__setitem__(0,None), _hide_item_list())).pack(side='left',padx=4); itv.bind('<Double-1>',edit_item); refresh_items()
# Item Master: live item-name search list while typing.
# This is attached specifically to Item Name (not Item Category), so category
# dropdown remains categories-only. Selecting a result closes the popup.
attach_item_autocomplete(es['name'])
# Use native ttk Combobox selection for Item Category, Purchase UOM and Stock UOM.
# The custom type-ahead popup was intercepting mouse/focus events and could prevent
# a clicked dropdown option from being committed to the field. These controls remain
# editable and their native dropdown values are preserved.

# Item Vendor Variations: one item can have different brands/variations by vendor.
vf=ttk.LabelFrame(f,text='ITEM VARIATION / VENDOR MAPPING')
vf.pack(fill='x',padx=8,pady=6)
vr=ttk.Frame(vf); vr.pack(pady=5)
vv={}
for i,(k,l,w) in enumerate([('item','Item Name',24),('vendor','Vendor',24),('brand','Brand',18),('variation','Item Variation',24),('code','Vendor Item Code',18)]):
    ttk.Label(vr,text=l).grid(row=0,column=i,padx=4,pady=2)
    if k in ('item','vendor'):
        e=ttk.Combobox(vr,width=w,state='normal')
    else:
        e=ttk.Entry(vr,width=w)
    e.grid(row=1,column=i,padx=4,pady=2); vv[k]=e

def refresh_item_vendor_lists():
    vv['item']['values']=[r[0] for r in conn.execute('SELECT name FROM items ORDER BY name')]
    vv['vendor']['values']=[r[0] for r in conn.execute('SELECT name FROM suppliers ORDER BY name')]
refresh_item_vendor_lists()
vv_tv=ttk.Treeview(vf,columns=('id','item','vendor','brand','variation','code'),show='headings',height=4)
for k,l,w in [('id','ID',45),('item','Item',160),('vendor','Vendor',150),('brand','Brand',130),('variation','Variation',170),('code','Vendor Item Code',130)]:
    vv_tv.heading(k,text=l); vv_tv.column(k,width=w)
vv_tv.pack(fill='x',padx=6,pady=4)
vv_sel=[None]
def refresh_item_vendor_table():
    vv_tv.delete(*vv_tv.get_children())
    for r in conn.execute('SELECT id,item,vendor,COALESCE(brand,\'\'),COALESCE(variation,\'\'),COALESCE(vendor_item_code,\'\') FROM item_vendors ORDER BY id DESC'):
        vv_tv.insert('', 'end', values=r)

def clear_item_vendor():
    vv_sel[0]=None
    for e in vv.values():
        e.delete(0,'end')

def save_item_vendor():
    item=vv['item'].get().strip(); vendor=vv['vendor'].get().strip(); brand=vv['brand'].get().strip(); variation=vv['variation'].get().strip(); code=vv['code'].get().strip()
    if not item or not vendor:
        return messagebox.showwarning('Item Variation','Select Item Name and Vendor.')
    try:
        if vv_sel[0]:
            conn.execute('UPDATE item_vendors SET item=?,vendor=?,brand=?,variation=?,vendor_item_code=? WHERE id=?',(item,vendor,brand,variation,code,vv_sel[0]))
        else:
            conn.execute('INSERT INTO item_vendors(item,vendor,brand,variation,vendor_item_code) VALUES(?,?,?,?,?)',(item,vendor,brand,variation,code))
        conn.commit(); refresh_item_vendor_table(); clear_item_vendor(); refresh_item_vendor_lists()
    except sqlite3.IntegrityError:
        messagebox.showerror('Item Variation','This Item + Vendor + Variation already exists.')
    except Exception as ex:
        conn.rollback(); messagebox.showerror('Item Variation',str(ex))

def edit_item_vendor(_=None):
    s=vv_tv.selection()
    if not s:return
    v=vv_tv.item(s[0],'values'); vv_sel[0]=int(v[0])
    for k,x in zip(('item','vendor','brand','variation','code'),v[1:]):
        vv[k].delete(0,'end'); vv[k].insert(0,x)

@_needs_admin('Delete an item-vendor link')
def delete_item_vendor():
    s=vv_tv.selection()
    if s and messagebox.askyesno('Delete','Delete selected Item/Vendor variation?'):
        conn.execute('DELETE FROM item_vendors WHERE id=?',(vv_tv.item(s[0],'values')[0],)); conn.commit(); refresh_item_vendor_table(); clear_item_vendor()

vb=ttk.Frame(vf); vb.pack(pady=3)
ttk.Button(vb,text='SAVE VARIATION',command=save_item_vendor,style='Save.TButton').pack(side='left',padx=4)
ttk.Button(vb,text='EDIT SELECTED',command=edit_item_vendor).pack(side='left',padx=4)
ttk.Button(vb,text='DELETE',command=delete_item_vendor).pack(side='left',padx=4)
ttk.Button(vb,text='CLEAR',command=clear_item_vendor).pack(side='left',padx=4)
vv_tv.bind('<Double-1>',edit_item_vendor)
refresh_item_vendor_table()

def entry_tab(title, table, fields, labels, insert_sql, select_sql, edit_sql, delete_sql, numeric_idx=(), dropdown_fields=(), date_field=False, date_label='Date (YYYY-MM-DD)'):
    f=ttk.Frame(nb); nb.add(f,text=title); form=ttk.Frame(f); form.pack(pady=8); es={}
    date_es=None
    row=0
    if date_field:
        ttk.Label(form,text=date_label).grid(row=row,column=0,padx=6,pady=3)
        date_es=ttk.Entry(form,width=34); date_es.grid(row=row,column=1,padx=6,pady=3); date_es.insert(0,today()); row+=1
    for i,(k,l) in enumerate(zip(fields,labels),start=row):
        ttk.Label(form,text=l).grid(row=i,column=0,padx=6,pady=3)
        if k in dropdown_fields:
            e=ttk.Combobox(form,width=31,state='readonly')
        else:
            e=ttk.Entry(form,width=34)
        e.grid(row=i,column=1,padx=6,pady=3); es[k]=e
    is_purchase = (title == 'Purchase Entry')
    tv_cols=('id','date')+tuple(fields)+(('total_amount',) if is_purchase else ())
    tv=ttk.Treeview(f,columns=tv_cols,show='headings',height=16); tv.heading('id',text='ID'); tv.heading('date',text='Date'); tv.column('id',width=55); tv.column('date',width=120)
    for k,l in zip(fields,labels): tv.heading(k,text=l); tv.column(k,width=135)
    if is_purchase:
        tv.heading('total_amount',text='Total Amount'); tv.column('total_amount',width=120)
    tv.pack(fill='both',expand=True,padx=8); selected=[None]
    def refresh():
        tv.delete(*tv.get_children())
        for r in conn.execute(select_sql):
            if is_purchase:
                rr=list(r)
                try: total=purchase_total_amount(rr[9],rr[7],rr[8],rr[10],rr[6])
                except Exception: total=0.0
                rr.append(f'₹{total:,.2f}')
                tv.insert('','end',values=rr)
            else:
                tv.insert('','end',values=r)
    def clear():
        selected[0]=None
        if date_es: date_es.delete(0,'end'); date_es.insert(0,today())
        [e.delete(0,'end') for e in es.values()]
        if is_purchase and 'purchase_total_var' in globals():
           purchase_total_var.set('₹0.00')
    def save():
        try:
            if date_es:
                dv=date_es.get().strip()
                if not parse_date(dv): return messagebox.showerror('Error','Date must be YYYY-MM-DD.')
            vals=[es[k].get().strip() for k in fields]
            if 'expiry_date' in fields and vals[fields.index('expiry_date')] and not parse_date(vals[fields.index('expiry_date')]):
                return messagebox.showerror('Error','Expiry Date must be YYYY-MM-DD.')
            vals2=[]
            for idx,v in enumerate(vals): vals2.append(float(v or 0) if idx in numeric_idx else v)
            params=([dv] if date_es else [])+vals2
            if selected[0]: conn.execute(edit_sql,params+[selected[0]])
            else: conn.execute(insert_sql,params)
            conn.commit(); clear(); refresh()
        except Exception as ex: messagebox.showerror('Error',str(ex))
    def edit(_=None):
        ss=tv.selection()
        if not ss:return
        v=tv.item(ss[0],'values'); selected[0]=int(v[0])
        if date_es: date_es.delete(0,'end'); date_es.insert(0,str(v[1])[:10])
        for k,x in zip(fields,v[2:]): es[k].delete(0,'end'); es[k].insert(0,x)
    def delete():
        ss=tv.selection()
        if ss and messagebox.askyesno('Delete','Delete selected record?'):
            conn.execute(delete_sql,(tv.item(ss[0],'values')[0],)); conn.commit(); refresh(); clear()
    bb=ttk.Frame(f); bb.pack(pady=6); ttk.Button(bb,text='SAVE',command=save).pack(side='left',padx=4); ttk.Button(bb,text='EDIT SELECTED',command=edit).pack(side='left',padx=4); ttk.Button(bb,text='DELETE',command=delete).pack(side='left',padx=4); ttk.Button(bb,text='CLEAR',command=clear).pack(side='left',padx=4); tv.bind('<Double-1>',edit); refresh()
    return refresh, es

# ======================================================================
# Vendor Contracts - fixed contract rate per Vendor + Item (+ validity dates)
# Purchase Order uses these automatically and LOCKS the rate.
# ======================================================================
def contract_rate(vendor,item,on_date=None):
    """Active contract rate (per PO rate unit) for vendor+item on the given date, or None when there is no contract."""
    on_date=(on_date or today())[:10]
    try:
        row=conn.execute("SELECT rate FROM vendor_contracts WHERE UPPER(TRIM(vendor))=UPPER(TRIM(?)) AND UPPER(TRIM(item))=UPPER(TRIM(?)) AND COALESCE(active,1)=1 AND (COALESCE(valid_from,'')='' OR valid_from<=?) AND (COALESCE(valid_to,'')='' OR valid_to>=?) ORDER BY COALESCE(valid_from,'') DESC,id DESC LIMIT 1",(vendor,item,on_date,on_date)).fetchone()
    except Exception:
        return None
    try: return float(row[0]) if row and row[0] is not None and float(row[0])>0 else None
    except Exception: return None

f=ttk.Frame(nb,style='Color.TFrame'); nb.add(f,text='Vendor Contracts')
ct_es={}; ct_sel=[None]
ct_head=ttk.LabelFrame(f,text='Contract Rate (Vendor + Item)',padding=8); ct_head.pack(fill='x',padx=10,pady=8)
for i,(k,l) in enumerate([('vendor','Vendor'),('item','Item'),('rate','Contract Rate / Unit'),('valid_from','Valid From (YYYY-MM-DD, blank = always)'),('valid_to','Valid To (YYYY-MM-DD, blank = no end)'),('notes','Notes')]):
    r=i//3; c=(i%3)*2
    ttk.Label(ct_head,text=l).grid(row=r,column=c,padx=4,pady=4,sticky='e')
    if k=='vendor': e=ttk.Combobox(ct_head,width=24,state='readonly')
    elif k=='item': e=ttk.Combobox(ct_head,width=24)
    else: e=ttk.Entry(ct_head,width=26)
    e.grid(row=r,column=c+1,padx=4,pady=4); ct_es[k]=e
ct_active_var=tk.IntVar(value=1)
ttk.Checkbutton(ct_head,text='Active',variable=ct_active_var).grid(row=2,column=0,padx=4,pady=4,sticky='e')
ct_search_var=tk.StringVar()
def ct_refresh_dropdowns(*_):
    try:
        ct_es['vendor']['values']=[r[0] for r in conn.execute('SELECT name FROM suppliers ORDER BY name')]
        ct_es['item']['values']=[r[0] for r in conn.execute('SELECT name FROM items ORDER BY name')]
    except Exception: pass
def ct_status(active,vf,vt):
    t=today()
    if not active: return 'DISABLED'
    if vf and vf>t: return 'UPCOMING'
    if vt and vt<t: return 'EXPIRED'
    return 'ACTIVE'
def ct_refresh_table(*_):
    ct_tv.delete(*ct_tv.get_children())
    q=ct_search_var.get().strip().upper()
    for r in conn.execute("SELECT id,vendor,item,rate,COALESCE(valid_from,''),COALESCE(valid_to,''),COALESCE(active,1),COALESCE(notes,'') FROM vendor_contracts ORDER BY vendor,item,valid_from DESC"):
        if q and q not in (r[1]+' '+r[2]).upper(): continue
        ct_tv.insert('','end',values=(r[0],r[1],r[2],f'{float(r[3]):,.2f}',r[4],r[5],ct_status(r[6],r[4],r[5]),r[7]))
def ct_clear(*_):
    ct_sel[0]=None
    for k in ('vendor','item'): ct_es[k].set('')
    for k in ('rate','valid_from','valid_to','notes'): ct_es[k].delete(0,'end')
    ct_active_var.set(1)
def ct_save():
    vendor=ct_es['vendor'].get().strip(); item=ct_es['item'].get().strip()
    vf=ct_es['valid_from'].get().strip(); vt=ct_es['valid_to'].get().strip(); notes=ct_es['notes'].get().strip()
    if not vendor or not conn.execute('SELECT 1 FROM suppliers WHERE name=?',(vendor,)).fetchone(): return messagebox.showwarning('Vendor Contract','Select a Vendor from the list.')
    if not item or not conn.execute('SELECT 1 FROM items WHERE name=?',(item,)).fetchone(): return messagebox.showwarning('Vendor Contract','Select an Item that exists in Item Master.')
    try:
        rate=float(ct_es['rate'].get())
        if rate<=0: raise ValueError
    except Exception: return messagebox.showwarning('Vendor Contract','Enter a contract rate greater than 0.')
    vf=norm_date(vf) if vf else ''; vt=norm_date(vt) if vt else ''
    if (vf and not parse_date(vf)) or (vt and not parse_date(vt)): return messagebox.showwarning('Vendor Contract','Dates must be YYYY-MM-DD (or blank).')
    if vf and vt and vf>vt: return messagebox.showwarning('Vendor Contract','Valid From is after Valid To.')
    if ct_active_var.get():
        lo=vf or '0000-01-01'; hi=vt or '9999-12-31'
        for rid,a,b in conn.execute("SELECT id,COALESCE(NULLIF(valid_from,''),'0000-01-01'),COALESCE(NULLIF(valid_to,''),'9999-12-31') FROM vendor_contracts WHERE UPPER(TRIM(vendor))=UPPER(TRIM(?)) AND UPPER(TRIM(item))=UPPER(TRIM(?)) AND COALESCE(active,1)=1",(vendor,item)):
            if rid!=ct_sel[0] and a<=hi and b>=lo:
                return messagebox.showwarning('Vendor Contract',f'This vendor + item already has an active contract ({a} to {b}) that overlaps these dates.\nEdit or disable that one first.')
    try:
        if ct_sel[0]: conn.execute('UPDATE vendor_contracts SET vendor=?,item=?,rate=?,valid_from=?,valid_to=?,active=?,notes=? WHERE id=?',(vendor,item,rate,vf,vt,ct_active_var.get(),notes,ct_sel[0]))
        else: conn.execute('INSERT INTO vendor_contracts(vendor,item,rate,valid_from,valid_to,active,notes) VALUES(?,?,?,?,?,?,?)',(vendor,item,rate,vf,vt,ct_active_var.get(),notes))
        conn.commit(); ct_clear(); ct_refresh_table()
    except Exception as ex:
        conn.rollback(); messagebox.showerror('Vendor Contract',str(ex))
def ct_edit(*_):
    s=ct_tv.selection()
    if not s: return
    rid=ct_tv.item(s[0],'values')[0]
    r=conn.execute("SELECT id,vendor,item,rate,COALESCE(valid_from,''),COALESCE(valid_to,''),COALESCE(active,1),COALESCE(notes,'') FROM vendor_contracts WHERE id=?",(rid,)).fetchone()
    if not r: return
    ct_clear(); ct_sel[0]=r[0]; ct_es['vendor'].set(r[1]); ct_es['item'].set(r[2])
    ct_es['rate'].insert(0,f'{float(r[3]):.4f}'.rstrip('0').rstrip('.')); ct_es['valid_from'].insert(0,r[4]); ct_es['valid_to'].insert(0,r[5]); ct_es['notes'].insert(0,r[7]); ct_active_var.set(1 if r[6] else 0)
@_needs_admin('Delete a Vendor Contract')
def ct_delete():
    s=ct_tv.selection()
    if s and messagebox.askyesno('Delete Contract','Delete selected contract?\n(Existing Purchase Orders are not changed.)'):
        conn.execute('DELETE FROM vendor_contracts WHERE id=?',(ct_tv.item(s[0],'values')[0],)); conn.commit(); ct_clear(); ct_refresh_table()
ct_bb=ttk.Frame(f); ct_bb.pack(pady=4)
ttk.Button(ct_bb,text='SAVE CONTRACT',command=ct_save,style='Save.TButton').pack(side='left',padx=4)
ttk.Button(ct_bb,text='EDIT SELECTED',command=ct_edit).pack(side='left',padx=4)
ttk.Button(ct_bb,text='DELETE SELECTED',command=ct_delete).pack(side='left',padx=4)
ttk.Button(ct_bb,text='CLEAR',command=ct_clear).pack(side='left',padx=4)
ttk.Label(ct_bb,text='   Search:').pack(side='left'); _cs=ttk.Entry(ct_bb,textvariable=ct_search_var,width=22); _cs.pack(side='left',padx=4); _cs.bind('<KeyRelease>',ct_refresh_table)
ct_tv=ttk.Treeview(f,columns=('id','vendor','item','rate','from','to','status','notes'),show='headings',height=16)
for k,l,w in [('id','ID',45),('vendor','Vendor',170),('item','Item',190),('rate','Rate',90),('from','Valid From',95),('to','Valid To',95),('status','Status',85),('notes','Notes',200)]: ct_tv.heading(k,text=l); ct_tv.column(k,width=w)
ct_tv.pack(fill='both',expand=True,padx=8,pady=5); ct_tv.bind('<Double-1>',ct_edit)
ct_refresh_dropdowns(); ct_refresh_table()

# Purchase Order - MULTIPLE ITEMS per vendor/PO (data-safe; does NOT create stock)
f=ttk.Frame(nb,style='Color.TFrame'); nb.add(f,text='Purchase Order')
po_es={}
po_head=ttk.Frame(f,style='Color.TFrame'); po_head.pack(pady=7)
for col,(k,l) in enumerate([('dt','PO Date (YYYY-MM-DD)'),('supplier','Vendor'),('expected_date','Expected Date (YYYY-MM-DD)'),('po_no','PO No')]):
    ttk.Label(po_head,text=l,style='Color.TLabel').grid(row=0,column=col*2,padx=5,pady=3)
    if k=='supplier': e=ttk.Combobox(po_head,width=20,state='readonly')
    else: e=ttk.Entry(po_head,width=18)
    e.grid(row=0,column=col*2+1,padx=5,pady=3); po_es[k]=e
po_es['dt'].insert(0,today())
po_es['po_no'].insert(0,'')
po_row=ttk.LabelFrame(f,text='Add Item to Purchase Order',padding=8); po_row.pack(fill='x',padx=10,pady=5)
po_fields=[('item','Item'),('category','Item Category'),('purchase_unit','Purchase Unit'),('pack_qty','Pack Capacity'),('uom','UOM'),('qty','Qty'),('rate','Rate / Unit'),('gst','GST %')]
for i,(k,l) in enumerate(po_fields):
    r=i//4; c=(i%4)*2
    ttk.Label(po_row,text=l).grid(row=r,column=c,padx=4,pady=3,sticky='e')
    if k in ('item','category','purchase_unit','uom'):
        e=ttk.Combobox(po_row,width=17,state='normal' if k=='item' else 'readonly')
    else: e=ttk.Entry(po_row,width=18)
    e.grid(row=r,column=c+1,padx=4,pady=3); po_es[k]=e
po_es['purchase_unit']['values']=pack_sizes; po_es['uom']['values']=uoms
po_total_var=tk.StringVar(value='₹0.00')
po_cart=[]
po_cart_tv=ttk.Treeview(f,columns=('item','category','purchase_unit','pack_size','uom','qty','rate','gst','amount','src'),show='headings',height=6)
for k,l,w in [('item','Item',150),('category','Category',105),('purchase_unit','Purchase Unit',95),('pack_size','Pack Size',80),('uom','UOM',60),('qty','Qty',60),('rate','Rate',75),('gst','GST%',60),('amount','Amount',95),('src','Rate Source',85)]: po_cart_tv.heading(k,text=l); po_cart_tv.column(k,width=w)
po_cart_tv.pack(fill='x',padx=10,pady=5)
def po_line_amount(qty,cap,rate,gst):
    base=float(qty or 0)*float(rate or 0)
    return base+(base*float(gst or 0)/100.0)
def po_refresh_dropdowns(*_):
    try:
        po_es['supplier']['values']=[r[0] for r in conn.execute('SELECT name FROM suppliers ORDER BY name')]
        po_es['item']['values']=[r[0] for r in conn.execute('SELECT name FROM items ORDER BY name')]
        po_es['category']['values']=[r[0] for r in conn.execute('SELECT name FROM categories WHERE UPPER(TRIM(name))<>\'UNCATEGORIZED\' ORDER BY name')]
        po_es['purchase_unit']['values']=pack_sizes; po_es['uom']['values']=uoms
    except Exception: pass
def po_next_number():
    prefix='PO-'+datetime.now().strftime('%Y%m%d')+'-'
    n=conn.execute("SELECT COUNT(*) FROM po_headers WHERE po_no LIKE ?",(prefix+'%',)).fetchone()[0] or 0
    return f'{prefix}{n+1:03d}'
def po_clear_line():
    po_es['rate'].config(state='normal')
    for k in ('item','pack_qty','qty','rate','gst'): po_es[k].delete(0,'end')
    for k in ('category','purchase_unit','uom'): po_es[k].set('')
    po_rate_note.set(''); po_total_var.set('₹0.00')
def po_fill_item(*_):
    item=po_es['item'].get().strip()
    row=conn.execute('SELECT category,gst,uom,pack_size,pack_qty FROM items WHERE name=?',(item,)).fetchone()
    if row:
        cat,gst,uom,pack,cap=row
        po_es['category'].set(cat or '')
        po_es['gst'].delete(0,'end'); po_es['gst'].insert(0,str(gst or 0))
        if uom: po_es['uom'].set(uom)
        if pack: po_es['purchase_unit'].set(pack)
        if cap: po_es['pack_qty'].delete(0,'end'); po_es['pack_qty'].insert(0,str(cap))
        po_apply_contract()
po_rate_note=tk.StringVar(value='')
po_prev_vendor=['']
po_vendor_hint=tk.StringVar(value='')
def po_vendor_filter(*_):
    """Only the items of the categories assigned to the vendor (Vendor Master). No category assigned = all items."""
    try:
        vendor=po_es['supplier'].get().strip(); vc=vendor_categories_of(vendor) if vendor else []
        if vc:
            names=[r[0] for r in conn.execute('SELECT name FROM items WHERE UPPER(TRIM(category)) IN (%s) ORDER BY name'%','.join('?'*len(vc)),[c.upper().strip() for c in vc])]
            po_es['category']['values']=vc
            _ct=', '.join(vc); _ct=_ct if len(_ct)<=110 else f'{len(vc)} categories ({_ct[:80].rsplit(",",1)[0]} ...)'
            po_vendor_hint.set(f'{vendor} supplies: {_ct}   ({len(names)} items)')
        else:
            names=[r[0] for r in conn.execute('SELECT name FROM items ORDER BY name')]
            po_es['category']['values']=[r[0] for r in conn.execute("SELECT name FROM categories WHERE UPPER(TRIM(name))<>'UNCATEGORIZED' ORDER BY name")]
            po_vendor_hint.set('No category assigned to this vendor - showing all items (set it in Vendor Master).' if vendor else '')
        po_es['item']['values']=names
    except Exception as _e: print('PO vendor filter:',_e)
def po_set_rate(value,locked):
    e=po_es['rate']; e.config(state='normal'); e.delete(0,'end')
    e.insert(0,(f'{float(value):.4f}'.rstrip('0').rstrip('.') if value else '0'))
    if locked: e.config(state='readonly')
def po_apply_contract(*_):
    """Vendor + Item chosen -> contract rate (locked) or 0 for manual entry."""
    vendor=po_es['supplier'].get().strip(); item=po_es['item'].get().strip()
    if not item or not conn.execute('SELECT 1 FROM items WHERE name=?',(item,)).fetchone(): return
    if not vendor:
        po_set_rate(0,False); po_rate_note.set('Select the Vendor first - the rate depends on the vendor contract.'); po_update_total(); return
    r=contract_rate(vendor,item,po_es['dt'].get().strip())
    if r: po_set_rate(r,True); po_rate_note.set(f'CONTRACT RATE {r:,.2f} applied (locked, cannot be edited)')
    else: po_set_rate(0,False); po_rate_note.set('No contract for this vendor + item: type the rate if you know it, otherwise leave 0.')
    po_update_total()
def po_vendor_changed(*_):
    v=po_es['supplier'].get().strip()
    if po_cart and v!=po_prev_vendor[0]:
        if not messagebox.askyesno('Purchase Order','Changing the vendor clears the items already added (rates depend on the vendor contract).\nContinue?'):
            po_es['supplier'].set(po_prev_vendor[0]); return
        po_cart.clear(); po_cart_tv.delete(*po_cart_tv.get_children()); po_total_var.set('₹0.00')
    po_prev_vendor[0]=v; po_vendor_filter(); po_apply_contract()
def po_update_total(*_):
    try:
        q=float(po_es['qty'].get() or 0); r=float(po_es['rate'].get() or 0); gst=float(po_es['gst'].get() or 0)
        po_total_var.set(f'₹{po_line_amount(q,1,r,gst):,.2f}')
    except Exception: po_total_var.set('₹0.00')
def po_add_line():
    item=po_es['item'].get().strip(); cat=po_es['category'].get().strip(); pack=po_es['purchase_unit'].get().strip(); uom=po_es['uom'].get().strip()
    if not item or not pack or not uom: return messagebox.showwarning('Purchase Order','Select Item, Purchase Unit and UOM.')
    try:
        cap=float(po_es['pack_qty'].get() or 0); qty=float(po_es['qty'].get() or 0); rate=float(po_es['rate'].get() or 0); gst=float(po_es['gst'].get() or 0)
        if cap<=0 or qty<=0 or rate<0: raise ValueError
    except Exception: return messagebox.showwarning('Purchase Order','Enter valid Qty, Pack Size and Rate.')
    vendor=po_es['supplier'].get().strip()
    if not vendor: return messagebox.showwarning('Purchase Order','Select the Vendor first (rate comes from the vendor contract).')
    _vc=vendor_categories_of(vendor)
    if _vc and cat.upper().strip() not in [x.upper().strip() for x in _vc]:
        return messagebox.showwarning('Purchase Order',f"{vendor} supplies only: {', '.join(_vc)}.\nItem '{item}' is in category '{cat}'.\nChoose another vendor, or change this vendor's categories in Vendor Master.")
    crate=contract_rate(vendor,item,po_es['dt'].get().strip()); src='CONTRACT' if crate else ('MANUAL' if rate>0 else 'ZERO')
    if crate: rate=crate
    amount=po_line_amount(qty,cap,rate,gst)
    line=(item,cat,pack,cap,uom,qty,rate,gst,amount); po_cart.append(line)
    po_cart_tv.insert('','end',values=(*line[:-1],f'₹{amount:,.2f}',src)); po_clear_line()
    po_total_var.set(f'₹{sum(x[8] for x in po_cart):,.2f}')
def po_remove_line():
    sel=po_cart_tv.selection()
    if sel:
        idx=po_cart_tv.index(sel[0]); po_cart_tv.delete(sel[0]); po_cart.pop(idx); po_total_var.set(f'₹{sum(x[8] for x in po_cart):,.2f}')
def po_clear():
    po_cart.clear(); po_cart_tv.delete(*po_cart_tv.get_children()); po_clear_line()
    po_es['dt'].delete(0,'end'); po_es['dt'].insert(0,today()); po_es['expected_date'].delete(0,'end'); po_es['po_no'].delete(0,'end'); po_es['po_no'].insert(0,po_next_number())
def po_save():
    dt=po_es['dt'].get().strip(); vendor=po_es['supplier'].get().strip(); expected=po_es['expected_date'].get().strip(); po_no=po_es['po_no'].get().strip() or po_next_number()
    if not vendor or not po_cart: return messagebox.showwarning('Purchase Order','Select Vendor and add at least one item.')
    final=[]
    for item,cat,pack,cap,uom,qty,rate,gst,amount in po_cart:
        crate=contract_rate(vendor,item,dt)
        if crate: rate=crate; src='CONTRACT'
        else:
            src='MANUAL' if rate>0 else 'ZERO'      # no contract and no manual rate -> 0
        final.append((item,cat,pack,cap,uom,qty,rate,gst,po_line_amount(qty,cap,rate,gst),src))
    try:
        cur=conn.cursor(); cur.execute('INSERT INTO po_headers(po_no,dt,supplier,expected_date,status,notes) VALUES(?,?,?,?,?,?)',(po_no,dt,vendor,expected,'OPEN',''))
        poid=cur.lastrowid
        for item,cat,pack,cap,uom,qty,rate,gst,amount,src in final:
            cur.execute('INSERT INTO po_lines(po_id,item,category,pack_size,pack_qty,uom,qty,rate,gst,amount,rate_source) VALUES(?,?,?,?,?,?,?,?,?,?,?)',(poid,item,cat,pack,cap,uom,qty,rate,gst,amount,src))
        conn.commit(); count=len(final); total=sum(x[8] for x in final); po_clear(); po_refresh_table()
        messagebox.showinfo('Purchase Order Saved',f'PO {po_no} raised successfully.\nItems: {count}\nTotal: ₹{total:,.2f}\n\nStock is NOT changed until the goods are received in Purchase Entry.')
        po_wa_after_save(poid)
    except Exception as ex:
        conn.rollback(); messagebox.showerror('Purchase Order Error',str(ex))
def po_refresh_table():
    po_tv.delete(*po_tv.get_children())
    for r in conn.execute("SELECT id,po_no,dt,supplier,expected_date,status,COALESCE((SELECT SUM(amount) FROM po_lines l WHERE l.po_id=po_headers.id),0),COALESCE(wa_status,'') FROM po_headers ORDER BY id DESC"):
        po_tv.insert('','end',values=(*r[:6],f'₹{float(r[6] or 0):,.2f}',r[7]))
@_needs_admin('Delete a Purchase Order')
def po_delete():
    s=po_tv.selection()
    if s and messagebox.askyesno('Delete PO','Delete selected Purchase Order?'):
        pid=po_tv.item(s[0],'values')[0]; conn.execute('DELETE FROM po_headers WHERE id=?',(pid,)); conn.commit(); po_refresh_table()
for k in ('qty','rate','gst','pack_qty'): po_es[k].bind('<KeyRelease>',po_update_total,add='+')
po_es['item'].bind('<<ComboboxSelected>>',po_fill_item); po_es['item'].bind('<KeyRelease>',po_fill_item,add='+')
ttk.Label(po_row,text='Current PO Total').grid(row=2,column=0,padx=4,pady=3,sticky='e'); ttk.Label(po_row,textvariable=po_total_var,font=('Segoe UI',10,'bold')).grid(row=2,column=1,padx=4,pady=3,sticky='w')
ttk.Button(po_row,text='ADD ITEM TO PO',command=po_add_line).grid(row=2,column=2,columnspan=2,padx=6,pady=5); ttk.Button(po_row,text='REMOVE SELECTED',command=po_remove_line).grid(row=2,column=4,padx=6,pady=5)
tk.Label(po_row,textvariable=po_rate_note,fg='#b45309',font=('Segoe UI',9,'bold'),anchor='w').grid(row=3,column=0,columnspan=8,padx=6,pady=2,sticky='w')
tk.Label(po_row,textvariable=po_vendor_hint,fg='#0f766e',font=('Segoe UI',9,'bold'),anchor='w').grid(row=4,column=0,columnspan=8,padx=6,pady=2,sticky='w')
po_bb=ttk.Frame(f); po_bb.pack(pady=5)
ttk.Button(po_bb,text='RAISE / SAVE PURCHASE ORDER',command=po_save,style='Save.TButton').pack(side='left',padx=5); ttk.Button(po_bb,text='CLEAR PO',command=po_clear,style='Color.TButton').pack(side='left',padx=5); ttk.Button(po_bb,text='DELETE SELECTED PO',command=po_delete).pack(side='left',padx=5)
po_tv=ttk.Treeview(f,columns=('id','po_no','date','supplier','expected','status','total','wa'),show='headings',height=8)
for k,l,w in [('id','ID',45),('po_no','PO No',120),('date','PO Date',90),('supplier','Vendor',150),('expected','Expected Date',110),('status','Status',80),('total','Total',110),('wa','WhatsApp',260)]: po_tv.heading(k,text=l); po_tv.column(k,width=w)
po_tv.pack(fill='both',expand=True,padx=8,pady=5)
po_refresh_dropdowns(); po_es['po_no'].insert(0,po_next_number()); po_refresh_table()

# ======================================================================
# WhatsApp (Meta WhatsApp Business Cloud API)  -  PO to vendor + reports to management
# Settings are stored ONLY on this PC: %LOCALAPPDATA%\RestaurantInventory\whatsapp_config.json
# ======================================================================
import io, queue
WA_CFG_FILE=APPDATA/'whatsapp_config.json'
WA_LOG_FILE=APPDATA/'whatsapp_log.txt'
WA_DEFAULTS={'phone_number_id':'','access_token':'','api_version':'v21.0','language':'en','default_cc':'91',
             'po_template':'po_notification','report_template':'report_notification','auto_send_po':True,
             'mgmt_numbers':'','schedule_enabled':False,'schedule_time':'09:00',
             'schedule_reports':['Department-wise Stock Out','Purchase Report','Current Stock'],'last_schedule_date':'',
             'phone_auto_minutes':15,'email_enabled':False,'smtp_host':'smtp.gmail.com','smtp_port':'587','smtp_user':'','smtp_pass':'','owner_emails':''}
def wa_load():
    cfg=dict(WA_DEFAULTS)
    try:
        if WA_CFG_FILE.exists(): cfg.update(json.loads(WA_CFG_FILE.read_text(encoding='utf-8')))
    except Exception as ex: print('whatsapp_config.json unreadable:',ex)
    return cfg
def wa_save(cfg):
    WA_CFG_FILE.write_text(json.dumps(cfg,indent=2),encoding='utf-8')
def wa_ready(cfg=None):
    cfg=cfg or wa_load()
    return wa is not None and bool(str(cfg.get('phone_number_id','')).strip()) and bool(str(cfg.get('access_token','')).strip())
def wa_problem(cfg=None):
    cfg=cfg or wa_load()
    if wa is None: return 'The file whatsapp_po.py is missing. Keep it in the same folder as inventory_app_v4.py.'
    if not str(cfg.get('phone_number_id','')).strip(): return 'Phone Number ID is empty.\n(This is NOT your mobile number - it is a 15-16 digit ID shown in Meta WhatsApp Business > API Setup.)'
    if not str(cfg.get('access_token','')).strip(): return 'Access Token is empty.\n(Long text starting with EAA... from Meta.)'
    return ''
def wa_not_ready_msg():
    return 'WhatsApp is not set up yet:\n\n'+wa_problem()+'\n\nClick WHATSAPP SETUP (Admin / Manager login), fill it, TEST CONNECTION, then SAVE.'
WA_OUT_DIR=APPDATA/'WhatsApp_Files'
def wa_manual_flow(to,text,fname,data,label):
    """FREE mode: save the file, copy it to the clipboard, open the WhatsApp chat with the message typed. User presses Ctrl+V and Enter."""
    WA_OUT_DIR.mkdir(parents=True,exist_ok=True); p=WA_OUT_DIR/fname; p.write_bytes(data)
    copied=False
    try:
        ps="Set-Clipboard -LiteralPath '"+str(p).replace("'","''")+"'"
        r=subprocess.run(['powershell','-NoProfile','-Command',ps],capture_output=True,timeout=20,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        copied=(r.returncode==0)
    except Exception: copied=False
    how=('File is COPIED.\n\n1. Click OK - the WhatsApp chat opens with the message ready.\n2. Click the message box, press Ctrl+V (file attaches), then press Enter.' if copied
         else 'Click OK - the WhatsApp chat and the folder containing the file will open.\n\nDrag the file into the chat and press Enter.')
    if not messagebox.askokcancel('Send on WhatsApp - '+label,how): return False
    url='whatsapp://send?phone='+to+'&text='+urllib.parse.quote(text)
    try: os.startfile(url)
    except Exception:
        try:
            import webbrowser; webbrowser.open('https://wa.me/'+to+'?text='+urllib.parse.quote(text))
        except Exception as ex: messagebox.showerror('WhatsApp',str(ex))
    if not copied:
        try: subprocess.Popen(['explorer','/select,',str(p)])
        except Exception: pass
    return True
def wa_log(msg):
    try:
        with open(WA_LOG_FILE,'a',encoding='utf-8') as fh: fh.write(datetime.now().strftime('%Y-%m-%d %H:%M:%S')+'  '+str(msg)+'\n')
    except Exception: pass
def wa_run_async(work,done):
    """Network call in a worker thread; 'done' runs back on the Tk thread (SQLite is touched only there)."""
    import threading
    q=queue.Queue()
    def run():
        try: q.put(('ok',work()))
        except Exception as ex: q.put(('err',str(ex)))
    threading.Thread(target=run,daemon=True).start()
    def poll():
        try: kind,val=q.get_nowait()
        except queue.Empty:
            root.after(300,poll); return
        try: done(kind,val)
        except Exception as ex: wa_log('callback error: '+str(ex))
    root.after(300,poll)

TEMPLATE_HELP=("Create these 2 templates in Meta WhatsApp Manager (Category: UTILITY, Language: English):\n\n"
"1) Name: po_notification\n   Header: DOCUMENT (sample PDF)\n   Body: Hello {{1}}, please find our Purchase Order {{2}} attached. Kindly confirm the order and delivery date. Thank you.\n\n"
"2) Name: report_notification\n   Header: DOCUMENT (sample file)\n   Body: {{1}} for {{2}} is attached.\n\n"
"Messages cannot be sent until Meta shows the template as APPROVED. The names here must match exactly.")

def wa_setup_dialog():
    if wa is None: return messagebox.showerror('WhatsApp','whatsapp_po.py is missing. Keep it in the same folder as this program.')
    if SESSION.get('role') not in ('ADMIN','MANAGER'): return messagebox.showwarning('WhatsApp','Only Admin / Manager can change WhatsApp settings.')
    cfg=wa_load()
    w=tk.Toplevel(root); w.title('WhatsApp Setup'); w.transient(root); w.grab_set()
    es={}
    rows=[('Meta Phone Number ID (15-16 digits, NOT mobile no.)','phone_number_id',False),('Meta Access Token (starts with EAA...)','access_token',True),('API version','api_version',False),
          ('Template language code','language',False),('Default country code','default_cc',False),('PO template name','po_template',False),
          ('Report template name','report_template',False),('Management numbers (comma separated)','mgmt_numbers',False),
          ('Sender Gmail address (for email reports)','smtp_user',False),('Gmail App Password (16 letters)','smtp_pass',True),('Owner email(s) (comma separated)','owner_emails',False)]
    for i,(l,k,secret) in enumerate(rows):
        ttk.Label(w,text=l).grid(row=i,column=0,padx=10,pady=4,sticky='e')
        e=ttk.Entry(w,width=46,show='*' if secret else ''); e.insert(0,str(cfg.get(k,''))); e.grid(row=i,column=1,padx=10,pady=4,sticky='w'); es[k]=e
    email_v=tk.IntVar(value=1 if cfg.get('email_enabled') else 0); auto_v=tk.IntVar(value=1 if cfg.get('auto_send_po') else 0); sch_v=tk.IntVar(value=1 if cfg.get('schedule_enabled') else 0)
    ttk.Checkbutton(w,text='Send PO to vendor on WhatsApp automatically after saving',variable=auto_v).grid(row=len(rows),column=0,columnspan=2,padx=10,pady=4,sticky='w')
    ttk.Checkbutton(w,text='Send daily reports automatically (program must be open on this PC)',variable=sch_v).grid(row=len(rows)+1,column=0,columnspan=2,padx=10,pady=2,sticky='w')
    ttk.Checkbutton(w,text='Send the daily reports to owners by EMAIL (free, fully automatic)',variable=email_v).grid(row=len(rows)+4,column=0,columnspan=2,padx=10,pady=2,sticky='w')
    ttk.Label(w,text='Daily send time (HH:MM, 24h)').grid(row=len(rows)+2,column=0,padx=10,pady=4,sticky='e')
    tm=ttk.Entry(w,width=10); tm.insert(0,cfg.get('schedule_time','09:00')); tm.grid(row=len(rows)+2,column=1,padx=10,pady=4,sticky='w')
    ttk.Label(w,text='Reports to send daily').grid(row=len(rows)+3,column=0,padx=10,pady=4,sticky='ne')
    lb=tk.Listbox(w,selectmode='multiple',height=6,exportselection=False,width=44); lb.grid(row=len(rows)+3,column=1,padx=10,pady=4,sticky='w')
    for j,t in enumerate(types):
        lb.insert('end',t)
        if t in cfg.get('schedule_reports',[]): lb.selection_set(j)
    def collect():
        c=dict(cfg)
        for k,e in es.items(): c[k]=e.get().strip()
        c['smtp_pass']=c['smtp_pass'].replace(' ',''); c['email_enabled']=bool(email_v.get()); c['auto_send_po']=bool(auto_v.get()); c['schedule_enabled']=bool(sch_v.get())
        t=tm.get().strip()
        if not re.fullmatch(r'([01]?\d|2[0-3]):[0-5]\d',t): raise ValueError('Daily send time must look like 09:00')
        c['schedule_time']=t.zfill(5); c['schedule_reports']=[types[j] for j in lb.curselection()]
        return c
    def save():
        try: c=collect()
        except Exception as ex: return messagebox.showerror('WhatsApp',str(ex),parent=w)
        warn=[]
        if not re.fullmatch(r'\d{13,20}',c['phone_number_id']): warn.append('Phone Number ID should be 15-16 digits from Meta (you may have typed a mobile number).')
        if len(c['access_token'])<60: warn.append('Access Token looks too short (Meta tokens are long, starting with EAA).')
        if warn and not messagebox.askyesno('WhatsApp','\n'.join(warn)+'\n\nSave anyway?',parent=w): return
        wa_save(c); messagebox.showinfo('WhatsApp','Settings saved.',parent=w); w.destroy()
    def test():
        try: c=collect()
        except Exception as ex: return messagebox.showerror('WhatsApp',str(ex),parent=w)
        def done(kind,val): messagebox.showinfo('WhatsApp','Connected OK:\n'+val,parent=w) if kind=='ok' else messagebox.showerror('WhatsApp',val,parent=w)
        wa_run_async(lambda: wa.test_connection(c),done)
    def open_log():
        try:
            if not WA_LOG_FILE.exists(): WA_LOG_FILE.write_text('',encoding='utf-8')
            os.startfile(str(WA_LOG_FILE))
        except Exception as ex: messagebox.showinfo('WhatsApp log',str(WA_LOG_FILE),parent=w)
    bb=ttk.Frame(w); bb.grid(row=len(rows)+5,column=0,columnspan=2,pady=10)
    def test_mail():
        try: c=collect()
        except Exception as ex: return messagebox.showerror('Email',str(ex),parent=w)
        def done(kind,val): messagebox.showinfo('Email','Test email sent. Check the owner inbox.',parent=w) if kind=='ok' else messagebox.showerror('Email',val,parent=w)
        wa_run_async(lambda: wa_send_email(c,'Test - Inventory software','Email reports are working.',[],force=True),done)
    ttk.Button(bb,text='TEST EMAIL',command=test_mail).pack(side='left',padx=4)
    ttk.Button(bb,text='TEST CONNECTION',command=test).pack(side='left',padx=4); ttk.Button(bb,text='SAVE',command=save,style='Save.TButton').pack(side='left',padx=4)
    ttk.Button(bb,text='TEMPLATE HELP',command=lambda: messagebox.showinfo('Template text',TEMPLATE_HELP,parent=w)).pack(side='left',padx=4)
    ttk.Button(bb,text='VIEW LOG',command=open_log).pack(side='left',padx=4); ttk.Button(bb,text='CLOSE',command=w.destroy).pack(side='left',padx=4)

# ---------------- Purchase Order -> vendor ----------------
def _po_set_wa(po_id,status,msg_id=''):
    conn.execute('UPDATE po_headers SET wa_status=?,wa_msg_id=?,wa_sent_at=? WHERE id=?',(status[:200],msg_id,datetime.now().strftime('%Y-%m-%d %H:%M:%S'),po_id)); conn.commit(); po_refresh_table(); wa_progress(status,status.startswith('SENDING'))
def po_send_whatsapp(po_id=None,auto=False):
    cfg=wa_load()
    if po_id is None:
        s=po_tv.selection()
        if not s: return messagebox.showwarning('WhatsApp','Select a Purchase Order in the list first.')
        po_id=int(po_tv.item(s[0],'values')[0])
    if wa is None: return messagebox.showwarning('WhatsApp',wa_not_ready_msg())
    manual=not wa_ready(cfg)       # free mode: no Meta account needed
    h=conn.execute('SELECT po_no,dt,supplier,expected_date,COALESCE(notes,\'\') FROM po_headers WHERE id=?',(po_id,)).fetchone()
    if not h: return
    po_no,dt,vendor,expected,notes=h
    lines=[tuple(r) for r in conn.execute('SELECT item,uom,qty,rate,gst,amount FROM po_lines WHERE po_id=? ORDER BY id',(po_id,))]
    ph=conn.execute('SELECT phone FROM suppliers WHERE UPPER(TRIM(name))=UPPER(TRIM(?))',(vendor,)).fetchone()
    to=wa.normalize_phone(ph[0] if ph else '',cfg.get('default_cc','91'))
    if not to:
        _po_set_wa(po_id,'NOT SENT - vendor mobile number missing/invalid')
        return messagebox.showwarning('WhatsApp',f'Vendor "{vendor}" has no valid mobile number.\nAdd it in Vendor Master, then select this PO and click SEND PO ON WHATSAPP.')
    if not auto and not manual and not messagebox.askyesno('WhatsApp',f'Send PO {po_no} to {vendor} (+{to}) on WhatsApp?'): return
    rname=(conn.execute("SELECT value FROM app_settings WHERE key='restaurant_name'").fetchone() or ['Restaurant'])[0]
    pdf=wa.make_po_pdf(rname,po_no,dt,vendor,expected,lines,notes)
    fname=re.sub(r'[^A-Za-z0-9_.-]','_',po_no)+'.pdf'
    if manual:
        if auto and not messagebox.askyesno('WhatsApp',f'PO {po_no} saved.\nOpen WhatsApp now to send it to {vendor}?'):
            return _po_set_wa(po_id,'NOT SENT - use SEND PO ON WHATSAPP')
        msg=f'Hello {vendor}, please find our Purchase Order {po_no} attached. Kindly confirm the order and delivery date. Thank you.'
        if wa_manual_flow(to,msg,fname,pdf,po_no): _po_set_wa(po_id,'OPENED in WhatsApp ('+datetime.now().strftime('%d-%b %H:%M')+') - press Enter to send')
        else: _po_set_wa(po_id,'NOT SENT - use SEND PO ON WHATSAPP')
        return
    _po_set_wa(po_id,'SENDING...')
    def work(): return wa.send_document_template(cfg,to,cfg.get('po_template'),fname,pdf,'application/pdf',[vendor,po_no])
    def done(kind,val):
        if kind=='ok':
            _po_set_wa(po_id,'SENT to WhatsApp ('+datetime.now().strftime('%d-%b %H:%M')+') +'+to[-4:].rjust(4,'*'),val[0]); wa_log(f'PO {po_no} -> {to} OK {val[0]}')
            if not auto: messagebox.showinfo('WhatsApp',f'PO {po_no} sent to {vendor}.')
        else:
            _po_set_wa(po_id,'FAILED: '+val.replace('\n',' ')[:150]); wa_log(f'PO {po_no} -> {to} FAILED {val}')
            messagebox.showerror('WhatsApp - PO not sent',f'PO {po_no} was saved but could NOT be sent:\n\n{val}\n\nYou can retry with SEND PO ON WHATSAPP.')
    wa_run_async(work,done)
def po_wa_after_save(po_id):
    cfg=wa_load()
    if cfg.get('auto_send_po',True): po_send_whatsapp(po_id,auto=True)
_orig_po_refresh_dropdowns=po_refresh_dropdowns
def po_refresh_dropdowns(*_):
    _orig_po_refresh_dropdowns(); po_vendor_filter()
po_wa_status=tk.StringVar(value='')
po_wa_bar=ttk.Progressbar(f,mode='indeterminate',length=220)
po_wa_lbl=tk.Label(f,textvariable=po_wa_status,font=('Segoe UI',10,'bold'),fg='#0f766e',anchor='w')
po_wa_lbl.pack(fill='x',padx=12,before=po_tv)
def wa_progress(msg,busy=False):
    po_wa_status.set(('WhatsApp: '+msg) if msg else '')
    try:
        if busy: po_wa_bar.pack(anchor='w',padx=12,before=po_tv); po_wa_bar.start(12)
        else: po_wa_bar.stop(); po_wa_bar.pack_forget()
    except Exception: pass
    try: root.update_idletasks()
    except Exception: pass
ttk.Button(po_bb,text='SEND PO ON WHATSAPP',command=lambda: po_send_whatsapp(None,False)).pack(side='left',padx=5)
ttk.Button(po_bb,text='WHATSAPP SETUP',command=wa_setup_dialog).pack(side='left',padx=5)
po_es['supplier'].bind('<<ComboboxSelected>>',po_vendor_changed)


# Purchase Entry - SIMPLE quantity/UOM model + invoice discount/transport
f=ttk.Frame(nb,style='Color.TFrame'); nb.add(f,text='Purchase Entry')
purchase_entry_frame=f
purchase_es={}
ph=ttk.Frame(f,style='Color.TFrame'); ph.pack(pady=7)
for col,(k,l) in enumerate([('dt','Purchase Date (YYYY-MM-DD)'),('supplier','Vendor'),('invoice','Invoice No'),('purchase_type','Purchase Type')]):
    ttk.Label(ph,text=l,style='Color.TLabel').grid(row=0,column=col*2,padx=5,pady=3)
    if k=='supplier': e=ttk.Combobox(ph,width=20,state='normal')
    elif k=='purchase_type': e=ttk.Combobox(ph,width=15,values=['CREDIT','CASH'],state='readonly'); e.set('CREDIT')
    else: e=ttk.Entry(ph,width=18)
    e.grid(row=0,column=col*2+1,padx=5,pady=3); purchase_es[k]=e
purchase_es['dt'].insert(0,today())
purchase_vendor_hint=tk.StringVar(); ttk.Label(f,textvariable=purchase_vendor_hint,foreground='#0f766e',font=('Segoe UI',9,'bold'),wraplength=1000,justify='center').pack(pady=(0,3))
rowf=ttk.LabelFrame(f,text='Purchase Item Entry - enter one item at a time',padding=8); rowf.pack(fill='x',padx=10,pady=5)
fields=[('item','Item'),('brand','Brand'),('category','Item Category'),('qty','Qty'),('uom','Purchase UOM'),('rate','Rate / Purchase UOM'),('gst','GST %'),('expiry_date','Expiry Date'),('taxable','Taxable Value (before GST)')]
for i,(k,l) in enumerate(fields):
    r=i//4; c=(i%4)*2
    if k=='taxable': r=0; c=8       # own column at the right of Qty (row 2 is used by the EXISTING STOCK info line)
    ttk.Label(rowf,text=l).grid(row=r,column=c,padx=4,pady=3,sticky='e')
    if k in ('item','brand','category','uom'):
        e=ttk.Combobox(rowf,width=17,state='normal' if k in ('item','brand','category') else 'readonly')
    else: e=ttk.Entry(rowf,width=18)
    e.grid(row=r,column=c+1,padx=4,pady=3); purchase_es[k]=e
purchase_es['uom']['values']=uoms
ttk.Label(rowf,text='Type Taxable Value + Qty  ->  Rate is calculated automatically',foreground='#0f766e',font=('Segoe UI',8,'bold')).grid(row=1,column=8,columnspan=2,sticky='w',padx=4)
purchase_total_var=tk.StringVar(value='₹0.00')
chargef=ttk.LabelFrame(f,text='Invoice Charges',padding=8); chargef.pack(fill='x',padx=10,pady=5)
for i,(k,l) in enumerate([('discount_type','Discount Type'),('discount_value','Discount'),('discount_gst','Discount GST % (optional)'),('transport','Transport Charges'),('transport_gst','Transport GST %'),('round_off','Round Off')]):
    ttk.Label(chargef,text=l).grid(row=0,column=i*2,padx=4,pady=3)
    if k=='discount_type': e=ttk.Combobox(chargef,width=12,values=['AMOUNT','PERCENT'],state='readonly'); e.set('AMOUNT')
    else: e=ttk.Entry(chargef,width=13)
    e.grid(row=0,column=i*2+1,padx=4,pady=3); purchase_es[k]=e
purchase_es['discount_value'].insert(0,'0'); purchase_es['discount_gst'].insert(0,'0'); purchase_es['transport'].insert(0,'0'); purchase_es['transport_gst'].insert(0,'0'); purchase_es['round_off'].insert(0,'0')
# V4: CASH purchase -> payment details (mode + reference) are shown only when Purchase Type = CASH
cash_frame=ttk.LabelFrame(f,text='CASH PURCHASE - PAYMENT DETAILS',padding=8)
cash_mode_var=tk.StringVar(value='CASH'); cash_ref_var=tk.StringVar(); cash_note_var=tk.StringVar(); cash_ref_lbl_var=tk.StringVar(value='Note (optional)')
ttk.Label(cash_frame,text='Paid By').grid(row=0,column=0,padx=4,pady=3)
cash_mode_cb=ttk.Combobox(cash_frame,textvariable=cash_mode_var,values=['CASH','UPI','NET BANKING'],state='readonly',width=14); cash_mode_cb.grid(row=0,column=1,padx=4,pady=3)
ttk.Label(cash_frame,textvariable=cash_ref_lbl_var).grid(row=0,column=2,padx=4,pady=3)
cash_ref_e=ttk.Entry(cash_frame,textvariable=cash_ref_var,width=34); cash_ref_e.grid(row=0,column=3,padx=4,pady=3)
ttk.Label(cash_frame,text='Remarks').grid(row=0,column=4,padx=4,pady=3)
cash_note_e=ttk.Entry(cash_frame,textvariable=cash_note_var,width=28); cash_note_e.grid(row=0,column=5,padx=4,pady=3)
def _cash_mode_changed(*_):
    m=cash_mode_var.get().upper()
    cash_ref_lbl_var.set({'UPI':'UPI ID / Txn Ref No *','NET BANKING':'Bank Name + UTR / Ref No *'}.get(m,'Cash Paid To / Note'))
def _toggle_cash_frame(*_):
    if purchase_es['purchase_type'].get().strip().upper()=='CASH': cash_frame.pack(fill='x',padx=10,pady=5,after=chargef)
    else: cash_frame.pack_forget()
def _reset_cash_frame():
    cash_mode_var.set('CASH'); cash_ref_var.set(''); cash_note_var.set(''); _cash_mode_changed(); _toggle_cash_frame()
cash_mode_cb.bind('<<ComboboxSelected>>',_cash_mode_changed)
purchase_es['purchase_type'].bind('<<ComboboxSelected>>',_toggle_cash_frame)
_cash_mode_changed()
# Optional multi-department issue allocations are entered per invoice line.
purchase_es['direct_issue']=ttk.Combobox(rowf,width=17,values=['NO','YES'],state='readonly'); purchase_es['direct_issue'].set('NO')
purchase_es['direct_department']=ttk.Combobox(rowf,width=17,state='normal')
line_issue_allocations={}
purchase_stock_lbl=ttk.Label(rowf,text='EXISTING STOCK: select an item to see old / opening stock and value.',font=('Segoe UI',10,'bold'),foreground='#6d28d9'); purchase_stock_lbl.grid(row=2,column=0,columnspan=6,padx=4,pady=4,sticky='w')
ttk.Label(rowf,text='Department issue quantities are entered directly in the item table below.').grid(row=3,column=0,columnspan=6,padx=4,pady=4,sticky='w')
ttk.Label(rowf,text='Purchase UOM/conversion comes from Item Master; issue quantities below use the Purchase UOM.',font=('Segoe UI',9,'bold')).grid(row=4,column=0,columnspan=8,padx=4,pady=4,sticky='w')
cart=[]
# Inline purchase grid: department issue quantities are visible beside each purchase row.
purchase_departments=[r[0] for r in conn.execute('SELECT name FROM departments ORDER BY name')]
_purchase_dep_cols=[f'dep{i}' for i in range(len(purchase_departments))]
purchase_grid_cols=('item','brand','category','opening','qty','uom','rate','gst',*_purchase_dep_cols,'total_issue','closing_stock','balance','issue_amount','amount','closing_value')
purchase_cart=ttk.Treeview(f,columns=purchase_grid_cols,show='headings',height=7)
_purchase_headings=[('item','Item Name',175),('brand','Brand',90),('category','Category',115),('opening','Actual Opening Stock',95),('qty','Purchase Qty',82),('uom','Purchase UOM',82),('rate','Rate/UOM',82),('gst','GST%',55)]
for k,l,w in _purchase_headings: purchase_cart.heading(k,text=l); purchase_cart.column(k,width=w,anchor='center' if k not in ('item','brand','category') else 'w',stretch=False)
for i,depname in enumerate(purchase_departments):
    col=_purchase_dep_cols[i]; purchase_cart.heading(col,text=depname.upper()); purchase_cart.column(col,width=max(82,min(120,len(depname)*7+20)),anchor='center',stretch=False)
for k,l,w in [('total_issue','Total Issue Qty',82),('closing_stock','Closing Stock',92),('balance','Balance Qty',82),('issue_amount','Issue Amount',100),('amount','Purchase Amount',110),('closing_value','Closing Value',110)]: purchase_cart.heading(k,text=l); purchase_cart.column(k,width=w,anchor='e' if k in ('issue_amount','amount','closing_value') else 'center',stretch=False)
purchase_cart.pack(fill='both',expand=True,padx=10,pady=(5,0))
purchase_cart_xscroll=ttk.Scrollbar(f,orient='horizontal',command=purchase_cart.xview); purchase_cart_xscroll.pack(fill='x',padx=10,pady=(0,5)); purchase_cart.configure(xscrollcommand=purchase_cart_xscroll.set)
ttk.Label(f,text='EDIT: select a row and click EDIT SELECTED LINE, or double-click an item/category/rate cell. Double-click a department quantity cell and type directly in that cell (no popup). Totals update automatically.',font=('Segoe UI',9,'bold')).pack(anchor='w',padx=12,pady=2)
# ---------- READ-ONLY stock/value previews ----------
# These helpers only READ saved data to show Opening/Closing qty and value on screen.
# They never write to the database and never change FIFO allocation (fifo_lots / rebuild_fifo /
# fifo_preview / current_stock_value are untouched).
def _stock_lots_after_saved(item):
    lots=fifo_lots(item)
    tx=[]
    base_dt,open_cut,purch_cut,issue_cut,waste_cut=_baseline_meta(item)
    iq="SELECT id,dt,issue_qty_base FROM issues WHERE item=?"; ip=(item,)
    wq="SELECT id,dt,qty,unit FROM wastage WHERE item=?"; wp=(item,)
    if base_dt and issue_cut:
        iq+=" AND id>?"; ip=(item,issue_cut); wq+=" AND id>?"; wp=(item,waste_cut)
    elif base_dt:
        iq+=" AND dt>?"; ip=(item,base_dt); wq+=" AND dt>?"; wp=(item,base_dt)
    for iid,dt,bqty in conn.execute(iq+" ORDER BY dt,id",ip): tx.append((str(dt),0,int(iid),float(bqty or 0)))
    for wid,dt,wv,wu in conn.execute(wq+" ORDER BY dt,id",wp): tx.append((str(dt),1,int(wid),qty_to_base(item,float(wv or 0),wu)))
    tx.sort(key=lambda x:(x[0],x[1],x[2]))
    for dt,typ,tid,need in tx:
        for lot in _fifo_order(lots,dt):
            if need<=1e-9: break
            take=min(need,lot['left']); lot['left']-=take; need-=take
    return lots

def _lots_value(lots):
    return sum(float(l['left'])*float(l['rate']) for l in lots if float(l.get('left') or 0)>1e-9 and float(l.get('rate') or 0)>0)

def _fifo_order(lots, dt):
    """FIFO by date. Stock dated on/before the issue date is used first; if that is not enough, the oldest
    later-dated stock is used (so purchases entered first and issues entered afterwards never get blocked)."""
    d=str(dt)[:10] if dt else ''
    if not d: return lots
    return [l for l in lots if str(l['dt'])[:10]<=d]+[l for l in lots if str(l['dt'])[:10]>d]

def _consume_fifo(lots, need, dt=None):
    """Oldest lot first (same order as the real FIFO). Works on a private copy of the lots."""
    cost=0.0; rem=float(need or 0)
    for lot in _fifo_order(lots,dt):
        if rem<=1e-9: break
        take=min(rem,lot['left'])
        if take>1e-9:
            lot['left']-=take; rem-=take; cost+=take*float(lot['rate'] or 0)
    return cost

def _base_per_uom(item, uom):
    try:
        v=float(issue_base_qty(item,1,uom)); return v if v>0 else 1.0
    except Exception: return 1.0

def existing_stock_in_uom(item, uom):
    """Current system stock of the item expressed in the given purchase UOM (display only)."""
    try:
        if not item_info(item): return 0.0
        return stock_numbers(item)[4]/_base_per_uom(item,uom)
    except Exception: return 0.0

def update_purchase_stock_info(*_):
    try:
        item=purchase_es['item'].get().strip()
        info=item_info(item) if item else None
        if not info:
            purchase_stock_lbl.config(text='EXISTING STOCK: select an item to see old / opening stock and value.'); return
        op,pu,iss,wa,cur=stock_numbers(item); val=current_stock_value(item)
        base=(info[2] or 'UNIT'); uom=purchase_es['uom'].get().strip().upper()
        txt=f'EXISTING STOCK: {cur:,.2f} {base}'
        if uom and uom!=base: txt+=f' = {cur/_base_per_uom(item,uom):,.2f} {uom}'
        txt+=f'   |   Opening {op:,.2f} + Purchased {pu:,.2f} - Issued {iss:,.2f} - Wastage {wa:,.2f} ({base})   |   Stock Value: Rs {val:,.2f}'
        # V5: show exactly how much this purchase will ADD to stock (so 52 BAG x 30 KG = 1,560 KG is never a surprise)
        try:
            _q=float(purchase_es['qty'].get() or 0)
            if _q>0 and uom:
                _ir=conn.execute("SELECT COALESCE(pack_size,''),COALESCE(pack_qty,1),COALESCE(pack_capacity_uom,''),COALESCE(NULLIF(uom,''),unit) FROM items WHERE name=?",(item,)).fetchone()
                _mp=str(_ir[0] or '').upper(); _mc=float(_ir[1] or 1); _mcu=str(_ir[2] or '').upper(); _msu=str(_ir[3] or '').upper()
                if uom==_mp and _mp and _mp!='LOOSE': _sp,_sc,_scu,_su=_mp,_mc,(_mcu or _msu),_msu
                else: _sp,_sc,_scu,_su='LOOSE',1.0,uom,uom
                _add,_x=_lot_base_and_rate(_q,0,_sc,_scu,_su,_sp,info[2])
                _how=(f'{_q:g} {uom} x {_sc:g} {_scu} per {uom}' if _sp!='LOOSE' else f'{_q:g} {uom}')
                txt+=f'\n>>> THIS PURCHASE: {_how} = {_add:,.2f} {base} will be ADDED to stock   |   Stock after this purchase: {cur+_add:,.2f} {base}'
        except Exception: pass
        purchase_stock_lbl.config(text=txt)
    except Exception:
        try: purchase_stock_lbl.config(text='EXISTING STOCK: not available')
        except Exception: pass

def purchase_line_preview(line):
    """READ-ONLY: (issue_value, closing_value) of a pending purchase line using the existing FIFO order
    (old stock first, then this purchase). Mirrors how save_purchase_batch stores the lot."""
    item,brand,cat,qty,uom,rate,gst,expiry,direct,alloc,amount=line[:11]
    info=item_info(item)
    if not info: raise ValueError('item not in master')
    irow=conn.execute("SELECT COALESCE(pack_size,''),COALESCE(pack_qty,1),COALESCE(pack_capacity_uom,''),COALESCE(NULLIF(uom,''),unit) FROM items WHERE name=?",(item,)).fetchone()
    mpack=str(irow[0] or '').upper(); mcap=float(irow[1] or 1); mcu=str(irow[2] or '').upper(); msu=str(irow[3] or '').upper()
    pu=str(uom).upper()
    if pu==mpack and mpack and mpack!='LOOSE': sp=mpack; sc=mcap; scu=mcu or msu; su=msu
    else: sp='LOOSE'; sc=1.0; scu=pu; su=pu
    base,unit_rate=_lot_base_and_rate(qty,rate,sc,scu,su,sp,info[2])
    dt=purchase_es['dt'].get().strip()
    if not parse_date(dt): dt=today()
    lots=_stock_lots_after_saved(item)
    lots.append({'type':'purchase','id':10**9,'dt':dt,'left':base,'rate':unit_rate})
    lots.sort(key=lambda x:(x['dt'],x['type'],x['id']))
    issued_base=sum(pack_to_base_qty(q,sc,scu,(msu or su)) for q in (alloc or {}).values())
    issue_cost=_consume_fifo(lots,issued_base,dt) if issued_base>0 else 0.0
    return issue_cost,_lots_value(lots)

def purchase_cart_values(line):
    alloc=line[9] or {}; qty=float(line[3] or 0); issued=sum(float(v or 0) for v in alloc.values())
    # Opening stock can be edited directly in the grid and is retained in the pending line.
    try: opening=float(line[11] or 0) if len(line)>11 else existing_stock_in_uom(line[0],line[4])
    except Exception: opening=0.0
    vals=[line[0],line[1],line[2],f'{opening:.2f}',qty,line[4],f'{float(line[5] or 0):.2f}',f'{float(line[6] or 0):.2f}']
    vals.extend(f'{float(alloc.get(dep,0) or 0):.2f}' for dep in purchase_departments)
    line_amount=float(line[10] or 0); issue_amount=(float(line[5] or 0)*issued if qty>0 else 0.0)
    closing=max(0.0,opening+qty-issued)
    # Issue Amount / Closing Value are FIFO previews: old stock is consumed first, then this purchase.
    closing_value_txt=''
    try:
        _fifo_issue,_closing_value=purchase_line_preview(line)
        issue_amount=_fifo_issue; closing_value_txt=f'₹{_closing_value:,.2f}'
    except Exception: pass
    vals.extend([f'{issued:.2f}',f'{closing:.2f}',f'{closing:.2f}',f'₹{issue_amount:,.2f}',f'₹{line_amount:,.2f}',closing_value_txt])
    return tuple(vals)

def edit_purchase_cart_line(event=None):
    sel=purchase_cart.selection()
    if not sel: return
    iid=sel[0]
    try: idx=purchase_cart.index(iid); line=list(cart[idx])
    except Exception: return
    # Department quantities are edited inside the selected Treeview cell (no popup).
    if event is not None:
        try:
            colnum=int(purchase_cart.identify_column(event.x)[1:])-1
            # Actual Opening Stock (column index 3) is editable in the same grid.
            if colnum == 3:
                bbox=purchase_cart.bbox(iid, '#4')
                if not bbox: return
                x,y,w,h=bbox
                editor=ttk.Entry(purchase_cart,justify='center'); editor.place(x=x,y=y,width=w,height=h)
                editor.insert(0,str(line[11] if len(line)>11 else 0)); editor.select_range(0,'end'); editor.focus_set()
                done={'value':False}
                def finish_opening(commit=True):
                    if done['value']: return
                    done['value']=True
                    try:
                        if commit:
                            opening=float(editor.get().strip() or 0)
                            if opening<0: raise ValueError
                            while len(line)<12: line.append(0)
                            line[11]=opening; cart[idx]=tuple(line)
                            purchase_cart.item(iid,values=purchase_cart_values(line)); update_purchase_total()
                    except ValueError:
                        messagebox.showwarning('Opening Stock','Enter a valid non-negative opening stock.',parent=root); done['value']=False; editor.focus_set(); return
                    if done['value']: editor.destroy()
                editor.bind('<Return>',lambda e:finish_opening(True)); editor.bind('<Escape>',lambda e:finish_opening(False)); editor.bind('<FocusOut>',lambda e:finish_opening(True))
                return
            dep_start=8
            if dep_start <= colnum < dep_start+len(purchase_departments):
                depname=purchase_departments[colnum-dep_start]
                bbox=purchase_cart.bbox(iid, f'#{colnum+1}')
                if not bbox: return
                x,y,w,h=bbox
                oldq=float((line[9] or {}).get(depname,0) or 0)
                editor=ttk.Entry(purchase_cart,justify='center')
                editor.place(x=x,y=y,width=w,height=h)
                editor.insert(0,str(oldq)); editor.select_range(0,'end'); editor.focus_set()
                done={'value':False}
                def finish_inline_edit(commit=True):
                    if done['value']: return
                    done['value']=True
                    try:
                        if commit:
                            newq=float(editor.get().strip() or 0)
                            if newq<0: raise ValueError
                            alloc=dict(line[9] or {}); alloc.pop(depname,None)
                            if newq>0: alloc[depname]=newq
                            if sum(float(v or 0) for v in alloc.values())>float(line[3])+1e-8:
                                messagebox.showwarning('Department Issue Qty','Total issue quantity cannot exceed purchase quantity.',parent=root)
                                done['value']=False; editor.focus_set(); return
                            line[9]=alloc; line[8]='YES' if alloc else 'NO'; cart[idx]=tuple(line)
                            purchase_cart.item(iid,values=purchase_cart_values(line)); update_purchase_total()
                    except ValueError:
                        messagebox.showwarning('Department Issue Qty','Enter a valid non-negative quantity.',parent=root)
                        done['value']=False; editor.focus_set(); return
                    finally:
                        if done['value']:
                            editor.destroy()
                editor.bind('<Return>',lambda e:finish_inline_edit(True))
                editor.bind('<Escape>',lambda e:finish_inline_edit(False))
                editor.bind('<FocusOut>',lambda e:finish_inline_edit(True))
                return
        except Exception as exc:
            print('Inline department edit error:',exc)
    win=tk.Toplevel(root); win.title('Edit Purchase Invoice Line'); win.transient(root); win.grab_set()
    fields=[('item','Item',str(line[0]),'entry'),('brand','Brand',str(line[1]),'entry'),('category','Category',str(line[2]),'category'),('qty','Quantity',str(line[3]),'entry'),('uom','Purchase UOM',str(line[4]),'uom'),('rate','Rate / UOM',str(line[5]),'entry'),('gst','GST %',str(line[6]),'entry'),('expiry','Expiry Date',str(line[7]),'entry')]
    widgets={}
    for r,(key,label,value,kind) in enumerate(fields):
        ttk.Label(win,text=label).grid(row=r,column=0,padx=8,pady=5,sticky='w')
        if kind=='category':
            vals=sorted({str(x[0]) for x in conn.execute("SELECT name FROM categories WHERE UPPER(TRIM(name))<>\'UNCATEGORIZED\'")} | ({str(line[2])} if str(line[2] or '').strip() and str(line[2]).strip().upper()!='UNCATEGORIZED' else set()))
            w=ttk.Combobox(win,width=32,values=vals); w.set(value)
        elif kind=='uom':
            vals=list(purchase_es['uom']['values']) if 'uom' in purchase_es else list(uoms)
            w=ttk.Combobox(win,width=32,values=vals); w.set(value)
        else:
            w=ttk.Entry(win,width=35); w.insert(0,value)
        w.grid(row=r,column=1,padx=8,pady=5,sticky='ew'); widgets[key]=w
    def save_line():
        try:
            item=widgets['item'].get().strip(); brand=widgets['brand'].get().strip(); cat=widgets['category'].get().strip()
            qty=float(widgets['qty'].get()); uom=widgets['uom'].get().strip().upper() or 'LOOSE'; rate=float(widgets['rate'].get()); gst=float(widgets['gst'].get()); expiry=widgets['expiry'].get().strip()
            if not item or qty<=0 or rate<0 or gst<0: raise ValueError
        except Exception:
            messagebox.showwarning('Edit Purchase Line','Enter a valid item, quantity, rate and GST.',parent=win); return
        if not cat or cat.upper()=='UNCATEGORIZED': cat=_category_for_item_name(item,current=cat)
        if not cat or cat.upper()=='UNCATEGORIZED':
            messagebox.showwarning('Edit Purchase Line','Select a valid Item Category.',parent=win); return
        try:
            conn.execute("UPDATE items SET category=? WHERE LOWER(TRIM(name))=LOWER(TRIM(?))",(cat,item))
            conn.execute("UPDATE purchases SET category=? WHERE LOWER(TRIM(item))=LOWER(TRIM(?)) AND (UPPER(TRIM(COALESCE(category,'')))='UNCATEGORIZED' OR TRIM(COALESCE(category,''))='')",(cat,item)); conn.commit()
        except Exception: conn.rollback()
        amount=qty*rate*(1+gst/100)
        new_line=(item,brand,cat,qty,uom,rate,gst,expiry,line[8],line[9],amount,(line[11] if (len(line)>11 and str(line[0]).strip()==item and str(line[4]).upper()==uom) else existing_stock_in_uom(item,uom)))
        cart[idx]=new_line
        purchase_cart.item(iid,values=purchase_cart_values(new_line))
        update_purchase_total(); win.destroy()
    ttk.Button(win,text='SAVE LINE CHANGES',command=save_line).grid(row=len(fields),column=0,columnspan=2,pady=10)
    win.bind('<Return>',lambda e:save_line())

purchase_cart.bind('<Double-1>',edit_purchase_cart_line)
# Explicit edit button so editing is discoverable; keeps double-click editing too.
_purchase_editbar=ttk.Frame(f); _purchase_editbar.pack(fill='x',padx=10,pady=(0,4))
ttk.Button(_purchase_editbar,text='EDIT SELECTED LINE',command=lambda:edit_purchase_cart_line(),style='Edit.TButton').pack(side='left',padx=2)
ttk.Label(_purchase_editbar,text='Select an item row first. Double-click Opening Stock or any department quantity cell to edit directly in the table; Closing Stock and Issue Amount update automatically. No department popup is used.',font=('Segoe UI',9)).pack(side='left',padx=8)
# Double-click any pending invoice row to correct its item name, category, quantity, UOM, rate or GST.
summary_lbl=ttk.Label(f,text='Items: ₹0.00 | Discount: ₹0.00 | Transport: ₹0.00 | Transport GST: ₹0.00 | GST: ₹0.00 | Grand Total: ₹0.00',font=('Segoe UI',10,'bold')); summary_lbl.pack(anchor='w',padx=12,pady=3)
_purchase_autofill_item=[None]
def purchase_row_clear():
    for k in ('item','brand','category','qty','uom','rate','gst','expiry_date','taxable'):
        try:
            w=purchase_es[k]
            if isinstance(w,ttk.Combobox): w.set('')     # read-only UOM box was never cleared by delete()
            else: w.delete(0,'end')
        except Exception: pass
    _purchase_autofill_item[0]=None
    try: _tx_mode[0]='rate'
    except Exception: pass
    try: purchase_es['uom']['values']=uoms
    except Exception: pass
    purchase_es['direct_issue'].set('NO'); purchase_es['direct_department'].set('')
    update_purchase_stock_info()
    update_purchase_total()
def purchase_fill_item(*_):
    item=purchase_es['item'].get().strip()
    row=conn.execute("SELECT category,COALESCE(brand,''),gst,COALESCE(NULLIF(uom,''),unit),COALESCE(pack_size,''),COALESCE(pack_qty,1),COALESCE(pack_capacity_uom,'') FROM items WHERE name=?",(item,)).fetchone()
    if row:
        cat,brand,gst,stock_uom,purchase_unit,pack_capacity,capacity_uom=row
        if not str(cat or '').strip() or str(cat).strip().upper()=='UNCATEGORIZED':
            cat=_category_for_item_name(item,current=cat)
            if cat:
                conn.execute("UPDATE items SET category=? WHERE name=?",(cat,item))
                conn.execute("UPDATE purchases SET category=? WHERE LOWER(TRIM(item))=LOWER(TRIM(?))",(cat,item))
                conn.commit()
        vbrands=[r[0] for r in conn.execute("SELECT DISTINCT brand FROM item_vendors WHERE item=? AND COALESCE(brand,'')<>'' ORDER BY brand",(item,))]
        purchase_es['brand'].set(brand or (vbrands[0] if len(vbrands)==1 else '')); purchase_es['brand']['values']=vbrands or ([brand] if brand else [])
        purchase_es['category'].set(cat or '')
        # Purchase UOM is normally the Item Master purchase unit (e.g. BTL),
        # while stock UOM/conversion remains hidden and is used automatically.
        purchase_values=[]
        if purchase_unit: purchase_values.append(str(purchase_unit).upper())
        if stock_uom and str(stock_uom).upper() not in purchase_values: purchase_values.append(str(stock_uom).upper())
        purchase_values += [u for u in uoms if u not in purchase_values]
        purchase_es['uom']['values']=purchase_values
        purchase_es['uom'].set(str(purchase_unit or stock_uom or '').upper())
        purchase_es['gst'].delete(0,'end'); purchase_es['gst'].insert(0,str(gst or 0))
        _purchase_autofill_item[0]=item
    elif _purchase_autofill_item[0] is not None:
        # Item was cleared / changed to a name that is not in Item Master: remove the old item's Brand, Category, UOM, GST.
        _purchase_autofill_item[0]=None
        for _k in ('brand','category','uom'):
            try: purchase_es[_k].set('')
            except Exception: pass
        try: purchase_es['gst'].delete(0,'end')
        except Exception: pass
        try: purchase_es['uom']['values']=uoms; purchase_es['brand']['values']=[]
        except Exception: pass
    update_purchase_stock_info()
    update_purchase_total()
def current_discount_amount(subtotal):
    try: v=float(purchase_es['discount_value'].get() or 0)
    except: v=0
    return min(subtotal,max(0.0, subtotal*v/100.0 if purchase_es['discount_type'].get().upper()=='PERCENT' else v))
def invoice_summary(lines=None):
    """GST is charged on the FULL item amount. The discount carries GST ONLY when 'Discount GST %' is entered
    (that GST is then deducted). Nothing is reduced automatically."""
    lines=cart if lines is None else lines
    subtotal=sum(float(x[3] or 0)*float(x[5] or 0) for x in lines)
    discount=current_discount_amount(subtotal)
    transport=float(purchase_es['transport'].get() or 0) if purchase_es.get('transport') else 0
    tgst=float(purchase_es['transport_gst'].get() or 0) if purchase_es.get('transport_gst') else 0
    roundoff=float(purchase_es['round_off'].get() or 0) if purchase_es.get('round_off') else 0
    try: dgst=float(purchase_es['discount_gst'].get() or 0)
    except Exception: dgst=0.0
    full_item_gst=sum(float(x[3] or 0)*float(x[5] or 0)*float(x[6] or 0)/100 for x in lines)
    item_gst=full_item_gst-discount*dgst/100.0          # net GST = item GST - GST on discount (only if entered)
    transport_gst_amount=transport*tgst/100
    grand=max(0,subtotal-discount)+transport+item_gst+transport_gst_amount+roundoff
    return subtotal,discount,transport,item_gst,transport_gst_amount,roundoff,grand
def update_purchase_total(*_):
    try:
        s=invoice_summary(); summary_lbl.config(text=f'Items: ₹{s[0]:,.2f} | Discount: ₹{s[1]:,.2f} | Transport: ₹{s[2]:,.2f} | Transport GST: ₹{s[4]:,.2f} | GST: ₹{s[3]:,.2f} | Grand Total: ₹{s[6]:,.2f}')
    except Exception: summary_lbl.config(text='Items: ₹0.00 | Discount: ₹0.00 | Transport: ₹0.00 | Transport GST: ₹0.00 | GST: ₹0.00 | Grand Total: ₹0.00')
def refresh_purchase_dropdowns(*_):
    try:
        cats=[r[0] for r in conn.execute('SELECT name FROM categories WHERE UPPER(TRIM(name))<>\'UNCATEGORIZED\' ORDER BY name')]; items=[r[0] for r in conn.execute('SELECT name FROM items ORDER BY name')]; vendors=[r[0] for r in conn.execute('SELECT name FROM suppliers ORDER BY name')]; deps=[r[0] for r in conn.execute('SELECT name FROM departments ORDER BY name')]
        purchase_es['category']['values']=cats; purchase_es['item']['values']=items; purchase_es['supplier']['values']=vendors; purchase_es['direct_department']['values']=deps
        if not purchase_es['item'].get().strip(): purchase_es['uom']['values']=uoms
    except Exception: pass
def purchase_vendor_changed(*_):
    # Show only the items of the categories assigned to the selected vendor (no category assigned = all items)
    try:
        vendor=purchase_es['supplier'].get().strip(); vc=vendor_categories_of(vendor)
        if vc:
            names=[r[0] for r in conn.execute('SELECT name FROM items WHERE UPPER(TRIM(category)) IN (%s) ORDER BY name'%','.join('?'*len(vc)),[c.upper().strip() for c in vc])]
            purchase_es['category']['values']=vc
            _ct=', '.join(vc); _ct=_ct if len(_ct)<=110 else f'{len(vc)} categories ({_ct[:80].rsplit(",",1)[0]} ...)'
            purchase_vendor_hint.set(f'{vendor} supplies: {_ct}   ({len(names)} items)')
        else:
            names=[r[0] for r in conn.execute('SELECT name FROM items ORDER BY name')]
            purchase_es['category']['values']=[r[0] for r in conn.execute("SELECT name FROM categories WHERE UPPER(TRIM(name))<>'UNCATEGORIZED' ORDER BY name")]
            purchase_vendor_hint.set('No category assigned to this vendor - showing all items.' if vendor else '')
        purchase_es['item']['values']=names
    except Exception as _e: print('Vendor filter:',_e)
_orig_refresh_purchase_dropdowns=refresh_purchase_dropdowns
def refresh_purchase_dropdowns(*_):
    _orig_refresh_purchase_dropdowns()
    purchase_vendor_changed()
    try: refresh_vendor_cat_list()
    except Exception: pass
def add_purchase_line():
    item=purchase_es['item'].get().strip(); brand=purchase_es['brand'].get().strip(); cat=purchase_es['category'].get().strip(); uom=purchase_es['uom'].get().strip().upper(); expiry=purchase_es['expiry_date'].get().strip(); direct=purchase_es['direct_issue'].get().strip().upper() or 'NO'; dep=purchase_es['direct_department'].get().strip()
    if not item or not uom: return messagebox.showwarning('Purchase Entry','Item and Purchase UOM are required.')
    if not cat or cat.upper()=='UNCATEGORIZED':
        cat=_category_for_item_name(item,current=cat)
        if cat:
            purchase_es['category'].set(cat)
            try:
                conn.execute("UPDATE items SET category=? WHERE LOWER(TRIM(name))=LOWER(TRIM(?))",(cat,item))
                conn.execute("UPDATE purchases SET category=? WHERE LOWER(TRIM(item))=LOWER(TRIM(?))",(cat,item)); conn.commit()
            except Exception: conn.rollback()
    if not cat or cat.upper()=='UNCATEGORIZED':
        return messagebox.showwarning('Purchase Entry','A valid Item Category is required. Add categories in Item Categories first.')
    _vc=vendor_categories_of(purchase_es['supplier'].get().strip())
    if _vc and cat.upper().strip() not in [x.upper().strip() for x in _vc]:
        return messagebox.showwarning('Purchase Entry',f"{purchase_es['supplier'].get().strip()} supplies only: {', '.join(_vc)}.\nItem '{item}' is in category '{cat}'.\nChoose a different vendor, or change this vendor's categories in Vendor Master.")
    try:
        qty=float(purchase_es['qty'].get() or 0); rate=float(purchase_es['rate'].get() or 0); gst=float(purchase_es['gst'].get() or 0)
        if qty<=0 or rate<0 or gst<0: raise ValueError
    except Exception: return messagebox.showwarning('Purchase Entry','Enter valid Qty, Rate and GST.')
    if expiry and not parse_date(expiry): return messagebox.showwarning('Purchase Entry','Expiry Date must be YYYY-MM-DD.')
    alloc=dict(line_issue_allocations.get(item,{}))
    if sum(alloc.values()) > qty + 1e-8:
        return messagebox.showwarning('Purchase Entry','Department issue total cannot exceed this item purchase quantity.')
    direct='YES' if alloc else 'NO'; dep=', '.join(f'{dn}: {q:g} {uom}' for dn,q in alloc.items())
    # Amount is always Qty × Rate of the purchased unit. Stock conversion is handled separately.
    amount=qty*rate*(1+gst/100)
    line=(item,brand,cat,qty,uom,rate,gst,expiry,direct,alloc,amount,existing_stock_in_uom(item,uom)); cart.append(line); purchase_cart.insert('','end',values=purchase_cart_values(line)); line_issue_allocations.pop(item,None); purchase_row_clear(); update_purchase_total()
def remove_purchase_line():
    sel=purchase_cart.selection()
    if sel:
        idx=purchase_cart.index(sel[0]); purchase_cart.delete(sel[0]); cart.pop(idx); update_purchase_total()
def next_grn_number():
    mx=0
    for (g,) in conn.execute("SELECT DISTINCT grn_no FROM purchases WHERE grn_no LIKE 'GRN-%'").fetchall():
        try: mx=max(mx,int(str(g)[4:]))
        except Exception: pass
    return mx+1
def assign_missing_grn():
    """One GRN per invoice (Vendor + Invoice No). Only fills EMPTY grn_no values; nothing else is touched."""
    try:
        if not conn.execute("SELECT 1 FROM purchases WHERE COALESCE(grn_no,'')='' LIMIT 1").fetchone(): return
        groups=conn.execute("SELECT LOWER(TRIM(supplier)),LOWER(TRIM(invoice)),MIN(id) FROM purchases WHERE COALESCE(grn_no,'')='' GROUP BY 1,2 ORDER BY 3").fetchall()
        n=next_grn_number()
        for sup,inv,_ in groups:
            ex=conn.execute("SELECT grn_no FROM purchases WHERE LOWER(TRIM(supplier))=? AND LOWER(TRIM(invoice))=? AND COALESCE(grn_no,'')<>'' LIMIT 1",(sup,inv)).fetchone()
            g=ex[0] if ex else f'GRN-{n:04d}'
            if not ex: n+=1
            conn.execute("UPDATE purchases SET grn_no=? WHERE LOWER(TRIM(supplier))=? AND LOWER(TRIM(invoice))=? AND COALESCE(grn_no,'')=''",(g,sup,inv))
        conn.commit()
    except Exception: conn.rollback()
def save_purchase_batch():
    dt=norm_date(purchase_es['dt'].get().strip()); supplier=purchase_es['supplier'].get().strip(); invoice=purchase_es['invoice'].get().strip()
    if not supplier or not invoice or not cart: return messagebox.showwarning('Purchase Entry','Enter Vendor, Invoice No and add at least one item.')
    ptype=purchase_es['purchase_type'].get().strip().upper() or 'CREDIT'
    pay_mode=''; pay_ref=''; pay_note=''
    if ptype=='CASH':
        pay_mode=cash_mode_var.get().strip().upper(); pay_ref=cash_ref_var.get().strip(); pay_note=cash_note_var.get().strip()
        if not pay_mode: return messagebox.showwarning('Cash Purchase','Select how the cash purchase was paid (CASH / UPI / NET BANKING).')
        if pay_mode in ('UPI','NET BANKING') and not pay_ref:
            return messagebox.showwarning('Cash Purchase','Enter the '+('UPI ID / Transaction Ref No' if pay_mode=='UPI' else 'Bank Name + UTR / Ref No')+' for this payment.')
    assign_missing_grn()
    ex_inv=conn.execute("SELECT grn_no,dt,supplier,invoice,UPPER(COALESCE(purchase_type,'CREDIT')) FROM purchases WHERE LOWER(TRIM(supplier))=LOWER(TRIM(?)) AND LOWER(TRIM(invoice))=LOWER(TRIM(?)) ORDER BY id LIMIT 1",(supplier,invoice)).fetchone()
    reuse_grn=None; keep_charges=False
    if ex_inv:
        messagebox.showerror('Duplicate Invoice',f'Invoice {ex_inv[3]} of {ex_inv[2]} is already saved (GRN {ex_inv[0]}, date {norm_date(ex_inv[1])}).\n\nOne invoice = one GRN. Duplicate invoice is not accepted.\nTo change items of this invoice use EDIT SELECTED PURCHASE.'); return
    if False:
        reuse_grn,dt,supplier,invoice,ptype=ex_inv
        try: keep_charges=all(float(purchase_es[k].get() or 0)==0 for k in ('discount_value','discount_gst','transport','transport_gst','round_off'))
        except Exception: keep_charges=False
    try:
        subtotal,discount,transport,item_gst,transport_gst_amount,roundoff,grand=invoice_summary()
        dval=float(purchase_es['discount_value'].get() or 0); dtype=purchase_es['discount_type'].get().upper()
        tgst=float(purchase_es['transport_gst'].get() or 0)
        grn_no=reuse_grn or f'GRN-{next_grn_number():04d}'
        for _line in cart:
            item,brand,cat,qty,uom,rate,gst,expiry,direct,dep,amount=_line[:11]
            # Item Master stores the one-time conversion: purchase unit (pack_size) +
            # capacity (pack_qty/capacity_uom) -> stock UOM (uom).
            irow=conn.execute("SELECT COALESCE(pack_size,''),COALESCE(pack_qty,1),COALESCE(pack_capacity_uom,''),COALESCE(NULLIF(uom,''),unit) FROM items WHERE name=?",(item,)).fetchone()
            master_pack=str(irow[0] or '').upper() if irow else ''
            master_cap=float(irow[1] or 1) if irow else 1.0
            master_cap_uom=str(irow[2] or '').upper() if irow else ''
            master_stock_uom=str(irow[3] or '').upper() if irow else uom
            purchase_unit=uom.upper()
            if purchase_unit == master_pack and master_pack and master_pack != 'LOOSE':
                stored_pack=master_pack; stored_cap=master_cap; stored_cap_uom=master_cap_uom or master_stock_uom; stored_uom=master_stock_uom
            else:
                # Direct purchase in base UOM (e.g. 200 ML or 5 KG) is stored as a
                # loose/base-UOM lot with no extra conversion.
                stored_pack='LOOSE'; stored_cap=1.0; stored_cap_uom=purchase_unit; stored_uom=purchase_unit
            alloc=dict(dep or {})
            purchase_department=(next(iter(alloc)) if len(alloc)==1 else ('MULTIPLE' if alloc else ''))
            purchase_cur=conn.execute('INSERT INTO purchases(dt,supplier,invoice,item,brand,category,pack_size,pack_qty,pack_capacity_uom,uom,qty,rate,gst,expiry_date,purchase_type,purchase_department,direct_issue) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',(dt,supplier,invoice,item,brand,cat,stored_pack,stored_cap,stored_cap_uom,stored_uom,qty,rate,gst,expiry,ptype,purchase_department,'YES' if alloc else 'NO'))
            purchase_row_id=purchase_cur.lastrowid
            conn.execute('UPDATE purchases SET grn_no=? WHERE id=?',(grn_no,purchase_row_id))
            for dep_name,issue_qty in alloc.items():
                base=pack_to_base_qty(issue_qty,stored_cap,stored_cap_uom,(master_stock_uom or stored_uom))  # convert to the item's STOCK UOM (e.g. 3 KG -> 3000 G)
                conn.execute('INSERT INTO issues(dt,department,item,brand,qty,unit,pack_size,pack_qty,uom,issue_uom,issue_qty_base,note) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',(dt,dep_name,item,brand,issue_qty,purchase_unit,stored_pack,stored_cap,stored_uom,purchase_unit,base,f'Direct Transfer from Purchase Invoice {invoice} [Purchase ID {purchase_row_id}]'))
        if not keep_charges: conn.execute('INSERT INTO purchase_invoice_charges(dt,supplier,invoice,discount_type,discount_value,discount_amount,transport,transport_gst,round_off,total,discount_gst) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(dt,supplier,invoice) DO UPDATE SET discount_type=excluded.discount_type,discount_value=excluded.discount_value,discount_amount=excluded.discount_amount,transport=excluded.transport,transport_gst=excluded.transport_gst,round_off=excluded.round_off,total=excluded.total,discount_gst=excluded.discount_gst',(dt,supplier,invoice,dtype,dval,discount,transport,tgst,roundoff,grand,float(purchase_es['discount_gst'].get() or 0)))
        conn.execute('UPDATE purchase_invoice_charges SET pay_mode=?,pay_ref=?,pay_note=? WHERE dt=? AND supplier=? AND invoice=?',(pay_mode,pay_ref,pay_note,dt,supplier,invoice))
        rebuild_fifo(); rebuild_department_stock_lots(); conn.commit(); sync_purchase_types_and_vendor_transactions()
        count=len(cart); direct_count=sum(1 for x in cart if x[8]=='YES'); cart.clear(); line_issue_allocations.clear(); purchase_cart.delete(*purchase_cart.get_children()); purchase_row_clear()
        for k,val in [('discount_value','0'),('discount_gst','0'),('transport','0'),('transport_gst','0'),('round_off','0')]: purchase_es[k].delete(0,'end'); purchase_es[k].insert(0,val)
        purchase_es['discount_type'].set('AMOUNT'); purchase_es['dt'].delete(0,'end'); purchase_es['dt'].insert(0,today())
        purchase_es['supplier'].set(''); purchase_es['invoice'].delete(0,'end'); purchase_es['purchase_type'].set('CREDIT'); _reset_cash_frame()
        update_purchase_total(); refresh_purchase_table(); refresh_item_lists(); stock(); show_report(); dashboard()
        messagebox.showinfo('Purchase Saved',f'{count} item(s) saved for Invoice {invoice}.\nGRN No: {grn_no}\n'+(f'Payment: {pay_mode}'+(f' ({pay_ref})' if pay_ref else '')+'\n' if ptype=='CASH' else '')+f'\nGrand Total: ₹{grand:,.2f}\nDiscount: ₹{discount:,.2f}\nTransport: ₹{transport:,.2f}\nTransport GST: ₹{transport_gst_amount:,.2f}\nItems with department issue: {direct_count}.\n\nFIFO stock logic retained; department issues are saved as issue records.')
    except Exception as ex: conn.rollback(); messagebox.showerror('Purchase Error',str(ex))
def clear_purchase_batch():
    cart.clear(); line_issue_allocations.clear(); purchase_cart.delete(*purchase_cart.get_children()); purchase_row_clear(); purchase_es['dt'].delete(0,'end'); purchase_es['dt'].insert(0,today())
    purchase_es['supplier'].set(''); purchase_es['invoice'].delete(0,'end'); purchase_es['purchase_type'].set('CREDIT'); _reset_cash_frame()
    for _k in ('discount_value','discount_gst','transport','transport_gst','round_off'): purchase_es[_k].delete(0,'end'); purchase_es[_k].insert(0,'0')
    purchase_es['discount_type'].set('AMOUNT'); update_purchase_total()
for k in ('item','qty','rate','gst','discount_value','discount_gst','transport','transport_gst','round_off','taxable'):
    purchase_es[k].bind('<KeyRelease>',update_purchase_total,add='+')
# Taxable Value <-> Rate: bill gives taxable value for the line -> Rate = Taxable Value / Qty (no manual division)
_tx_lock=[False]; _tx_mode=['rate']   # which field the user typed LAST: 'rate' or 'taxable'
def _tx_set(entry,text):
    entry.delete(0,'end'); entry.insert(0,text)
def _tx_from_taxable(*_):
    if _tx_lock[0]: return
    _tx_mode[0]='taxable'
    try:
        tv=purchase_es['taxable'].get().strip()
        if not tv: return
        t=float(tv); q=float(purchase_es['qty'].get() or 0)
        _tx_lock[0]=True
        try:
            if q>0: _tx_set(purchase_es['rate'],(f'{t/q:.8f}'.rstrip('0').rstrip('.') or '0'))
        finally: _tx_lock[0]=False
        update_purchase_total()
    except Exception: _tx_lock[0]=False
def _tx_from_rate(*_):
    if _tx_lock[0]: return
    _tx_mode[0]='rate'
    try:
        q=float(purchase_es['qty'].get() or 0); r=float(purchase_es['rate'].get() or 0)
        _tx_lock[0]=True
        try: _tx_set(purchase_es['taxable'],(f'{q*r:.2f}' if q>0 and r>0 else ''))
        finally: _tx_lock[0]=False
    except Exception: _tx_lock[0]=False
def _tx_from_qty(*_):
    # qty changed: keep whatever the user typed last (taxable value fixed -> rate moves; rate fixed -> taxable moves)
    m=_tx_mode[0]
    if m=='taxable' and purchase_es['taxable'].get().strip(): _tx_from_taxable()
    else: _tx_from_rate()
    _tx_mode[0]=m
purchase_es['taxable'].bind('<KeyRelease>',_tx_from_taxable,add='+')
purchase_es['rate'].bind('<KeyRelease>',_tx_from_rate,add='+')
purchase_es['qty'].bind('<KeyRelease>',_tx_from_qty,add='+')
purchase_es['item'].bind('<KeyRelease>',purchase_fill_item,add='+'); purchase_es['item'].bind('<<ComboboxSelected>>',purchase_fill_item)
for _ev in ('<<ComboboxSelected>>','<FocusOut>','<KeyRelease>'): purchase_es['supplier'].bind(_ev,purchase_vendor_changed,add='+')
purchase_es['item'].bind('<FocusIn>',purchase_vendor_changed,add='+')
_ALLOWED_CACHE={}
def _purchase_allowed_item_names():
    """Items of the categories assigned to the selected vendor (None = vendor has no categories = all items)."""
    vendor=purchase_es['supplier'].get().strip()
    if not vendor: return None
    ck=(vendor.lower(),int(_time_mod.time()//20))
    if ck in _ALLOWED_CACHE: return _ALLOWED_CACHE[ck]
    vc=vendor_categories_of(vendor)
    res=None
    if vc: res=set(r[0] for r in conn.execute('SELECT name FROM items WHERE UPPER(TRIM(category)) IN (%s)'%','.join('?'*len(vc)),[c.upper().strip() for c in vc]))
    _ALLOWED_CACHE.clear(); _ALLOWED_CACHE[ck]=res
    return res
purchase_es['item']._allowed_names_fn=_purchase_allowed_item_names
purchase_es['uom'].bind('<<ComboboxSelected>>',update_purchase_stock_info,add='+')
purchase_es['qty'].bind('<KeyRelease>',update_purchase_stock_info,add='+')
# No separate Add-to-Invoice button: Enter in the final item field appends the line below.
purchase_es['expiry_date'].bind('<Return>', lambda event: (add_purchase_line(), 'break')[1])
ttk.Label(rowf,text='MULTIPLE ITEMS: Enter item details and click ADD ITEM TO INVOICE (or press ENTER in Expiry Date). Repeat for each item. Keep the same Vendor and Invoice No.; click SAVE INVOICE only once after all rows are added.',wraplength=680,justify='left').grid(row=2,column=6,columnspan=2,padx=6,pady=5,sticky='w')
bb=ttk.Frame(f); bb.pack(pady=5); ttk.Button(bb,text='ADD ITEM TO INVOICE',command=add_purchase_line,style='Save.TButton').pack(side='left',padx=5); ttk.Button(bb,text='SAVE INVOICE (ALL ITEM ROWS)',command=save_purchase_batch,style='Save.TButton').pack(side='left',padx=5); ttk.Button(bb,text='REMOVE SELECTED LINE',command=remove_purchase_line).pack(side='left',padx=5); ttk.Button(bb,text='CLEAR INVOICE',command=clear_purchase_batch,style='Color.TButton').pack(side='left',padx=5); ttk.Button(bb,text='EDIT SELECTED PURCHASE',command=lambda: edit_saved_purchase(),style='Edit.TButton').pack(side='left',padx=5); ttk.Button(bb,text='DELETE SELECTED PURCHASE',command=lambda: delete_purchase_selected()).pack(side='left',padx=5)
ttk.Button(bb,text='EDIT SELECTED ITEM CATEGORY',command=lambda: edit_category_for_item((purchase_tv.item(purchase_tv.selection()[0],'values')[4] if purchase_tv.selection() else ''))).pack(side='left',padx=5)
purchase_history_base=('id','date','supplier','invoice','item','brand','category','qty','uom','rate','gst','expiry')
purchase_history_deps=tuple(f'hdep{i}' for i in range(len(purchase_departments)))
purchase_history_cols=(*purchase_history_base,*purchase_history_deps,'total_issue','closing_stock','issue_amount','amount','grn')
# V4: GRN CHECK - search by GRN No / Invoice No / Vendor and see whether the GRN entry exists
purchase_search_filter=['']
grn_search_var=tk.StringVar()
gsf=ttk.LabelFrame(f,text='GRN CHECK / SEARCH  (type GRN No, Invoice No or Vendor name)',padding=6); gsf.pack(fill='x',padx=8,pady=(6,0))
grn_search_e=ttk.Entry(gsf,textvariable=grn_search_var,width=30); grn_search_e.pack(side='left',padx=4)
grn_status_lbl=tk.Label(gsf,text='',font=('Segoe UI',10,'bold'),anchor='w',justify='left')
def grn_search(event=None):
    t=grn_search_var.get().strip(); purchase_search_filter[0]=t
    try: refresh_purchase_table()
    except Exception as ex: print('GRN search refresh:',ex)
    if not t:
        grn_status_lbl.config(text='',fg='black'); return
    like=f'%{t}%'
    rows=conn.execute("SELECT COALESCE(grn_no,''),supplier,invoice,substr(dt,1,10),UPPER(COALESCE(purchase_type,'CREDIT')),COUNT(*) FROM purchases WHERE COALESCE(grn_no,'') LIKE ? OR invoice LIKE ? OR supplier LIKE ? GROUP BY grn_no,supplier,invoice,dt,purchase_type ORDER BY dt DESC,grn_no DESC",(like,like,like)).fetchall()
    if rows:
        lines=[f'\u2714 GRN ENTRY FOUND  ({len(rows)} invoice(s))']
        for g,sup,inv,d,pt,n in rows[:4]:
            lines.append(f'   {g or "NO GRN"}  |  {sup}  |  Invoice {inv}  |  {d}  |  {pt}  |  {n} item(s)')
        if len(rows)>4: lines.append(f'   ... and {len(rows)-4} more (see table below)')
        grn_status_lbl.config(text='\n'.join(lines),fg='#15803d')
    else:
        grn_status_lbl.config(text=f'\u2718 NO GRN ENTRY FOUND for "{t}"  -  purchase is not saved / GRN not generated.',fg='#b91c1c')
def grn_search_clear():
    grn_search_var.set(''); grn_search()
ttk.Button(gsf,text='SEARCH',command=grn_search,style='Save.TButton').pack(side='left',padx=4)
ttk.Button(gsf,text='SHOW ALL',command=grn_search_clear).pack(side='left',padx=4)
grn_status_lbl.pack(side='left',padx=12,fill='x',expand=True)
grn_search_e.bind('<Return>',grn_search)
purchase_tv=ttk.Treeview(f,columns=purchase_history_cols,show='headings',height=8)
for k,l,w in [('id','ID',45),('date','Date',85),('supplier','Vendor',110),('invoice','Invoice',90),('item','Item',140),('brand','Brand',90),('category','Category',105),('qty','Purchase Qty',75),('uom','Purchase UOM',80),('rate','Rate/UOM',80),('gst','GST%',50),('expiry','Expiry',85)]: purchase_tv.heading(k,text=l); purchase_tv.column(k,width=w,stretch=False)
for i,depname in enumerate(purchase_departments):
    col=purchase_history_deps[i]; purchase_tv.heading(col,text=depname.upper()); purchase_tv.column(col,width=max(82,min(120,len(depname)*7+20)),anchor='center',stretch=False)
for k,l,w in [('total_issue','Total Issue Qty',85),('closing_stock','Closing Stock',95),('issue_amount','Issue Amount',100),('amount','Purchase Amount',110),('grn','GRN No',85)]: purchase_tv.heading(k,text=l); purchase_tv.column(k,width=w,anchor='e' if k in ('issue_amount','amount') else 'center',stretch=False)
purchase_tv.pack(fill='both',expand=True,padx=8,pady=(5,0))
purchase_tv_xscroll=ttk.Scrollbar(f,orient='horizontal',command=purchase_tv.xview); purchase_tv_xscroll.pack(fill='x',padx=8,pady=(0,5)); purchase_tv.configure(xscrollcommand=purchase_tv_xscroll.set)
def _refresh_purchase_table_body():
    purchase_tv.delete(*purchase_tv.get_children())
    _ps=purchase_search_filter[0] if 'purchase_search_filter' in globals() else ''
    _pwhere=''; _pargs=()
    if _ps: _pwhere="WHERE COALESCE(grn_no,'') LIKE ? OR invoice LIKE ? OR supplier LIKE ?"; _pargs=(f'%{_ps}%',)*3
    _cols=list(purchase_history_cols); _cols.remove('grn'); _cols.insert(_cols.index('invoice')+1,'grn'); purchase_tv['displaycolumns']=_cols
    rows=conn.execute("SELECT id,dt,supplier,invoice,item,COALESCE(brand,''),category,qty,uom,rate,gst,expiry_date,COALESCE(pack_size,'LOOSE'),COALESCE(pack_qty,1),COALESCE(pack_capacity_uom,uom),COALESCE(grn_no,'') FROM purchases "+_pwhere+" ORDER BY id DESC",_pargs).fetchall()
    for r in rows:
        pid,dt,vendor,invoice,item,brand,cat,qty,uom,rate,gst,expiry,pack,cap,capuom,grn=r
        alloc={d:0.0 for d in purchase_departments}
        note=f'Direct Transfer from Purchase Invoice {invoice} [Purchase ID {pid}]'
        issue_rows=conn.execute("SELECT department,qty,issue_uom,COALESCE(issue_qty_base,0),id FROM issues WHERE dt=? AND item=? AND note=? ORDER BY id",(dt,item,note)).fetchall()
        if not issue_rows:
            issue_rows=conn.execute("SELECT department,qty,issue_uom,COALESCE(issue_qty_base,0),id FROM issues WHERE dt=? AND item=? AND note=? ORDER BY id",(dt,item,f'Direct Transfer from Purchase Invoice {invoice}')).fetchall()
        for dep,q,iu,baseq,iid in issue_rows:
            if dep in alloc:
                # Store allocation in the same UOM as the purchase row whenever possible.
                alloc[dep]+=float(q or 0)
        issued=sum(alloc.values())
        base_amount=purchase_total_amount(qty,cap,uom,rate,pack)
        issue_amount=0.0
        for dep,q,iu,baseq,iid in issue_rows:
            cost=conn.execute('SELECT COALESCE(issue_cost,0) FROM issues WHERE id=?',(iid,)).fetchone()[0] or 0
            issue_amount += float(cost or 0)
        closing=max(0.0,float(qty or 0)-issued)
        vals=[pid,dt,vendor,invoice,item,brand,cat,qty,uom,f'{float(rate or 0):.2f}',f'{float(gst or 0):.2f}',expiry]
        vals.extend(f'{alloc[d]:.2f}' for d in purchase_departments)
        vals.extend([f'{issued:.2f}',f'{closing:.2f}',f'₹{issue_amount:,.2f}',f"₹{purchase_invoice_amount(qty,cap,uom,rate,pack,gst):,.2f}",grn])
        purchase_tv.insert('','end',values=vals)

def refresh_purchase_table():
    assign_missing_grn()
    with _FastRead(): _refresh_purchase_table_body()

@_needs_admin('Delete a saved Purchase')
def delete_purchase_selected():
    s=purchase_tv.selection()
    if not s:
        messagebox.showwarning('Delete Purchase','Select a saved purchase row in the bottom table first.',parent=root); return
    vals=purchase_tv.item(s[0],'values'); pid=int(vals[0]); dt=str(vals[1]); vendor=str(vals[2]); invoice=str(vals[3]); item=str(vals[4])
    linked=conn.execute("SELECT id FROM issues WHERE dt=? AND item=? AND note=?",(dt,item,f'Direct Transfer from Purchase Invoice {invoice} [Purchase ID {pid}]')).fetchall()
    if not linked:
        linked=conn.execute("SELECT id FROM issues WHERE dt=? AND item=? AND note=?",(dt,item,f'Direct Transfer from Purchase Invoice {invoice}')).fetchall()
    if linked:
        used=conn.execute('SELECT COUNT(*) FROM sales_allocations WHERE lot_id IN (SELECT id FROM department_stock_lots WHERE issue_id IN ('+','.join('?' for _ in linked)+'))',tuple(x[0] for x in linked)).fetchone()[0]
        if used:
            messagebox.showerror('Cannot Delete Purchase','This purchase has department stock already consumed by Sales. Correct the sales entries first; no data was changed.',parent=root); return
    prompt='Delete the selected purchase line?'
    if linked: prompt+=f'\n\n{len(linked)} linked department issue row(s) for this invoice/item will also be deleted.'
    if not messagebox.askyesno('Confirm Delete',prompt,parent=root): return
    try:
        conn.execute('BEGIN')
        if linked:
            ids=[x[0] for x in linked]; marks=','.join('?' for _ in ids)
            conn.execute(f'DELETE FROM department_stock_lots WHERE issue_id IN ({marks})',ids)
            conn.execute(f'DELETE FROM issue_allocations WHERE issue_id IN ({marks})',ids)
            conn.execute(f'DELETE FROM issues WHERE id IN ({marks})',ids)
        conn.execute('DELETE FROM purchases WHERE id=?',(pid,))
        conn.execute('DELETE FROM purchase_invoice_charges WHERE supplier=? AND invoice=? AND dt=? AND NOT EXISTS (SELECT 1 FROM purchases WHERE supplier=? AND invoice=? AND dt=?)',(vendor,invoice,dt,vendor,invoice,dt))
        rebuild_fifo(); rebuild_department_stock_lots(); conn.commit()
        sync_purchase_types_and_vendor_transactions(); refresh_purchase_table(); stock(); show_report(); dashboard()
        messagebox.showinfo('Purchase Deleted','Selected purchase line deleted and dependent stock summaries refreshed.',parent=root)
    except Exception as exc:
        conn.rollback(); messagebox.showerror('Delete Purchase Error',str(exc),parent=root)

# ---------- EDIT SAVED PURCHASE (no delete / re-entry needed) ----------
def _purchase_storage_fields(item, purchase_unit):
    """Same conversion rule used when a purchase is saved: returns (pack,cap,cap_uom,stock_uom)."""
    irow=conn.execute("SELECT COALESCE(pack_size,''),COALESCE(pack_qty,1),COALESCE(pack_capacity_uom,''),COALESCE(NULLIF(uom,''),unit) FROM items WHERE name=?",(item,)).fetchone()
    mpack=str(irow[0] or '').upper() if irow else ''
    mcap=float(irow[1] or 1) if irow else 1.0
    mcu=str(irow[2] or '').upper() if irow else ''
    msu=str(irow[3] or '').upper() if irow else purchase_unit
    pu=str(purchase_unit).upper()
    if pu==mpack and mpack and mpack!='LOOSE': return mpack,mcap,(mcu or msu),msu
    return 'LOOSE',1.0,pu,pu

def _linked_purchase_issue_ids(pid,dt,invoice,item):
    rows=conn.execute("SELECT id FROM issues WHERE dt=? AND item=? AND note=?",(dt,item,f'Direct Transfer from Purchase Invoice {invoice} [Purchase ID {pid}]')).fetchall()
    if not rows:
        rows=conn.execute("SELECT id FROM issues WHERE dt=? AND item=? AND note=?",(dt,item,f'Direct Transfer from Purchase Invoice {invoice}')).fetchall()
    return [r[0] for r in rows]

def _issues_used_by_sales(ids):
    if not ids: return False
    marks=','.join('?' for _ in ids)
    return conn.execute('SELECT COUNT(*) FROM sales_allocations WHERE lot_id IN (SELECT id FROM department_stock_lots WHERE issue_id IN ('+marks+'))',tuple(ids)).fetchone()[0]>0

@_needs_admin('Edit a saved Purchase invoice')
def edit_saved_purchase(_=None):
    """Edit a saved INVOICE: header + charges + ALL items of that invoice in one window."""
    sel=purchase_tv.selection()
    if not sel:
        messagebox.showwarning('Edit Purchase','Select a saved purchase row in the bottom table first.',parent=root); return
    pid0=int(purchase_tv.item(sel[0],'values')[0])
    hd=conn.execute("SELECT dt,supplier,invoice,UPPER(COALESCE(purchase_type,'CREDIT')),COALESCE(grn_no,'') FROM purchases WHERE id=?",(pid0,)).fetchone()
    if not hd:
        messagebox.showerror('Edit Purchase','Selected purchase no longer exists.',parent=root); return
    odt,osup,oinv,optype,ogrn=hd
    raw=conn.execute("SELECT id,item,COALESCE(brand,''),COALESCE(category,''),qty,uom,rate,gst,COALESCE(expiry_date,''),COALESCE(pack_size,'') FROM purchases WHERE dt=? AND supplier=? AND invoice=? ORDER BY id",(odt,osup,oinv)).fetchall()
    L=[]
    for r in raw:
        pid,item,brand,cat,qty,uom,rate,gst,exp,pack=r
        pu=(pack if pack and pack.upper()!='LOOSE' else uom)
        linked=_linked_purchase_issue_ids(pid,odt,oinv,item)
        issued=sum(float(x[0] or 0) for x in conn.execute('SELECT qty FROM issues WHERE id IN ('+','.join('?' for _ in linked)+')',tuple(linked))) if linked else 0.0
        d=dict(id=pid,item=item,brand=brand,category=cat,qty=float(qty or 0),uom=str(pu).upper(),rate=float(rate or 0),gst=float(gst or 0),expiry=exp,linked=linked,issued=issued)
        d['orig']=dict(d); L.append(d)
    ch=conn.execute('SELECT discount_type,discount_value,transport,transport_gst,round_off,discount_gst,COALESCE(discount_amount,0) FROM purchase_invoice_charges WHERE dt=? AND supplier=? AND invoice=?',(odt,osup,oinv)).fetchone() or ('AMOUNT',0,0,0,0,0,0)
    dgst0=ch[5]
    if dgst0 is None:   # OLD invoice: it used the automatic rule -> show the equivalent % so the total stays the same
        _sub=sum(d['qty']*d['rate'] for d in L)
        dgst0=round(sum(d['qty']*d['rate']*d['gst'] for d in L)/_sub,4) if (_sub and float(ch[6] or 0)>0) else 0

    _pm=conn.execute("SELECT COALESCE(pay_mode,''),COALESCE(pay_ref,'') FROM purchase_invoice_charges WHERE dt=? AND supplier=? AND invoice=? ORDER BY id DESC LIMIT 1",(odt,osup,oinv)).fetchone() or ('','')
    win=tk.Toplevel(root); win.title(f'Edit Purchase Invoice {oinv}   |   GRN: {ogrn or "-"}'); win.transient(root); win.grab_set(); win.geometry('1120x720')
    top=ttk.Frame(win); top.pack(fill='x',padx=10,pady=(10,2))
    H={}
    def hfield(parent,r,c,key,label,val,values=None,state=None,width=18):
        ttk.Label(parent,text=label).grid(row=r,column=c*2,padx=4,pady=3,sticky='e')
        if values is not None: w=ttk.Combobox(parent,width=width,values=values,state=state or 'normal'); w.set(val)
        else: w=ttk.Entry(parent,width=width+2); w.insert(0,str(val))
        w.grid(row=r,column=c*2+1,padx=4,pady=3,sticky='w'); H[key]=w
    hfield(top,0,0,'dt','Purchase Date',norm_date(odt))
    hfield(top,0,1,'supplier','Vendor',osup,[r[0] for r in conn.execute('SELECT name FROM suppliers ORDER BY name')],width=22)
    try: attach_typeahead(H['supplier'],_vendor_names)
    except Exception: pass
    hfield(top,0,2,'invoice','Invoice No',oinv)
    hfield(top,0,3,'ptype','Purchase Type',optype,['CREDIT','CASH'],'readonly',width=10)
    hfield(top,1,0,'dtype','Discount Type',str(ch[0] or 'AMOUNT').upper(),['AMOUNT','PERCENT'],'readonly')
    hfield(top,1,1,'dval','Discount',f'{float(ch[1] or 0):g}')
    hfield(top,1,2,'transport','Transport Charges',f'{float(ch[2] or 0):g}')
    hfield(top,1,3,'tgst','Transport GST %',f'{float(ch[3] or 0):g}')
    hfield(top,2,0,'roundoff','Round Off',f'{float(ch[4] or 0):g}')
    hfield(top,2,1,'dgst','Discount GST % (optional)',f'{float(dgst0 or 0):g}')
    hfield(top,2,2,'pmode','Cash Paid By',_pm[0],['','CASH','UPI','NET BANKING'],'readonly',width=12)
    hfield(top,2,3,'pref','UPI / UTR / Ref',_pm[1])

    ttk.Label(win,text=f'ALL ITEMS OF THIS INVOICE ({len(L)}) - select a row, change the fields below, click UPDATE LINE. Finally click SAVE INVOICE.',font=('Segoe UI',9,'bold')).pack(anchor='w',padx=12,pady=(8,2))
    cols=[('id','ID',50),('item','Item',210),('brand','Brand',100),('category','Category',120),('qty','Qty',70),('uom','Purchase UOM',90),('rate','Rate',80),('gst','GST %',60),('expiry','Expiry',95),('issued','Dept Issued Qty',100),('amount','Amount (incl. GST)',120)]
    fr=ttk.Frame(win); fr.pack(fill='both',expand=True,padx=10)
    tv=ttk.Treeview(fr,columns=[c[0] for c in cols],show='headings',height=9,selectmode='browse')
    for k,l,w in cols: tv.heading(k,text=l); tv.column(k,width=w,anchor='w' if k in('item','brand','category') else 'center',stretch=False)
    sb=ttk.Scrollbar(fr,orient='vertical',command=tv.yview); tv.configure(yscrollcommand=sb.set); tv.pack(side='left',fill='both',expand=True); sb.pack(side='right',fill='y')
    def vals(d): return (d['id'],d['item'],d['brand'],d['category'],f"{d['qty']:g}",d['uom'],f"{d['rate']:g}",f"{d['gst']:g}",d['expiry'],f"{d['issued']:g}" if d['linked'] else '0',f"₹{d['qty']*d['rate']*(1+d['gst']/100):,.2f}")
    for d in L: tv.insert('','end',iid=str(d['id']),values=vals(d))
    tot_lbl=ttk.Label(win,text='',font=('Segoe UI',10,'bold')); tot_lbl.pack(anchor='w',padx=12,pady=(4,0))
    def totals():
        try:
            sub=sum(d['qty']*d['rate'] for d in L)
            dv=float(H['dval'].get() or 0); disc=min(sub,max(0.0,sub*dv/100.0 if H['dtype'].get().upper()=='PERCENT' else dv))
            tr=float(H['transport'].get() or 0); tg=float(H['tgst'].get() or 0); ro=float(H['roundoff'].get() or 0); dg=float(H['dgst'].get() or 0)
            igst=sum(d['qty']*d['rate']*d['gst']/100 for d in L)-disc*dg/100
            grand=max(0,sub-disc)+tr+igst+tr*tg/100+ro
            return sub,disc,tr,igst,tr*tg/100,ro,grand
        except Exception: return None
    def show_tot(*_):
        t=totals()
        tot_lbl.config(text=('Items: ₹%.2f | Discount: ₹%.2f | Transport: ₹%.2f | GST: ₹%.2f | Transport GST: ₹%.2f | Grand Total: ₹%.2f'%(t[0],t[1],t[2],t[3],t[4],t[6])) if t else 'Check numbers in charges')
    for k in ('dval','dgst','transport','tgst','roundoff'): H[k].bind('<KeyRelease>',show_tot)
    H['dtype'].bind('<<ComboboxSelected>>',show_tot)

    ed=ttk.LabelFrame(win,text='Selected item line'); ed.pack(fill='x',padx=10,pady=6)
    E={}
    def efield(r,c,key,label,values=None,state=None,width=16):
        ttk.Label(ed,text=label).grid(row=r,column=c*2,padx=4,pady=3,sticky='e')
        w=ttk.Combobox(ed,width=width,values=values,state=state or 'normal') if values is not None else ttk.Entry(ed,width=width+2)
        w.grid(row=r,column=c*2+1,padx=4,pady=3,sticky='w'); E[key]=w
    efield(0,0,'item','Item',[r[0] for r in conn.execute('SELECT name FROM items ORDER BY name')],width=26)
    efield(0,1,'brand','Brand'); efield(0,2,'category','Category',[r[0] for r in conn.execute("SELECT name FROM categories WHERE UPPER(TRIM(name))<>'UNCATEGORIZED' ORDER BY name")])
    efield(1,0,'qty','Qty'); efield(1,1,'uom','Purchase UOM',list(uoms)); efield(1,2,'rate','Rate / UOM')
    efield(2,0,'gst','GST %'); efield(2,1,'expiry','Expiry (YYYY-MM-DD)')
    cur=[None]
    def load_line(_=None):
        s_=tv.selection()
        if not s_: return
        d=next(x for x in L if str(x['id'])==s_[0]); cur[0]=d
        for k in E:
            E[k].config(state='normal'); E[k].delete(0,'end'); E[k].insert(0,f"{d[k]:g}" if isinstance(d[k],float) else str(d[k]))
        if d['linked']:
            E['item'].config(state='disabled')   # V5: Purchase UOM can now be corrected even for direct-issue lines
    tv.bind('<<TreeviewSelect>>',load_line)
    def update_line():
        d=cur[0]
        if not d:
            messagebox.showwarning('Edit Invoice','Select an item row first.',parent=win); return False
        try:
            item=d['item'] if d['linked'] else E['item'].get().strip(); uom=E['uom'].get().strip().upper()
            qty=float(E['qty'].get()); rate=float(E['rate'].get()); gst=float(E['gst'].get()); exp=E['expiry'].get().strip(); cat=E['category'].get().strip()
            if not item or not uom or qty<=0 or rate<0 or gst<0 or (exp and not parse_date(exp)): raise ValueError
        except Exception:
            messagebox.showwarning('Edit Invoice','Enter valid Item, Qty (>0), Purchase UOM, Rate, GST and Expiry (YYYY-MM-DD).',parent=win); return False
        if not conn.execute('SELECT 1 FROM items WHERE name=?',(item,)).fetchone():
            messagebox.showwarning('Edit Invoice','Item must exist in Item Master.',parent=win); return False
        if not cat or cat.upper()=='UNCATEGORIZED': cat=_category_for_item_name(item,current=cat)
        if not cat or cat.upper()=='UNCATEGORIZED':
            messagebox.showwarning('Edit Invoice','Select a valid Item Category.',parent=win); return False
        if d['linked'] and uom==d['orig']['uom'] and qty<d['issued']-1e-8:
            messagebox.showwarning('Edit Invoice',f"Qty cannot be less than the quantity already issued to departments ({d['issued']:g}).",parent=win); return False
        d.update(item=item,brand=E['brand'].get().strip(),category=cat,qty=qty,uom=uom,rate=rate,gst=gst,expiry=exp)
        tv.item(str(d['id']),values=vals(d)); show_tot(); return True
    ttk.Button(ed,text='UPDATE LINE',command=update_line,style='Save.TButton').grid(row=2,column=4,padx=10,pady=3)
    note=ttk.Label(ed,text='Items issued directly to departments: Item is locked. If you change Purchase UOM / Qty, the department issue rows are converted too (Qty cannot go below the issued qty when UOM is unchanged).',foreground='#b45309'); note.grid(row=3,column=0,columnspan=6,sticky='w',padx=6,pady=(0,4))
    show_tot()
    if L: tv.selection_set(str(L[0]['id'])); load_line()

    def save_all():
        if cur[0] is not None:   # keep any edit typed but not yet applied
            try:
                if (E['qty'].get()!=f"{cur[0]['qty']:g}" or E['rate'].get()!=f"{cur[0]['rate']:g}" or E['gst'].get()!=f"{cur[0]['gst']:g}" or E['brand'].get().strip()!=cur[0]['brand'] or E['category'].get().strip()!=cur[0]['category'] or E['expiry'].get().strip()!=cur[0]['expiry'] or (not cur[0]['linked'] and E['item'].get().strip()!=cur[0]['item']) or E['uom'].get().strip().upper()!=cur[0]['uom']):
                    if not update_line(): return
            except Exception: pass
        try:
            ndt=norm_date(H['dt'].get().strip()); nsup=H['supplier'].get().strip(); ninv=H['invoice'].get().strip(); nptype=H['ptype'].get().strip().upper() or 'CREDIT'
            dtype=H['dtype'].get().strip().upper() or 'AMOUNT'; dval=float(H['dval'].get() or 0); tr=float(H['transport'].get() or 0); tg=float(H['tgst'].get() or 0); ro=float(H['roundoff'].get() or 0); dg=float(H['dgst'].get() or 0)
            if not parse_date(ndt) or not nsup or not ninv or dval<0 or tr<0 or tg<0: raise ValueError
            npmode=H['pmode'].get().strip().upper() if nptype=='CASH' else ''; npref=H['pref'].get().strip() if nptype=='CASH' else ''
            if npmode in ('UPI','NET BANKING') and not npref:
                messagebox.showwarning('Edit Invoice','Enter the UPI ID / UTR / Reference for this payment.',parent=win); return
        except Exception:
            messagebox.showwarning('Edit Invoice','Enter valid Date, Vendor, Invoice No and charges.',parent=win); return
        ids=[d['id'] for d in L]
        if conn.execute('SELECT 1 FROM purchases WHERE LOWER(TRIM(supplier))=LOWER(TRIM(?)) AND LOWER(TRIM(invoice))=LOWER(TRIM(?)) AND id NOT IN ('+','.join('?' for _ in ids)+')',(nsup,ninv,*ids)).fetchone():
            messagebox.showwarning('Edit Invoice','That Vendor + Invoice No already exists. Duplicate invoice is not accepted.',parent=win); return
        if ndt!=odt and _issues_used_by_sales([i for d in L for i in d['linked']]):
            messagebox.showerror('Edit Invoice','Date cannot be changed: department stock of this invoice is already used in Sales.',parent=win); return
        for d in L:
            o=d['orig']
            if (d['qty']!=o['qty'] or d['rate']!=o['rate'] or d['item']!=o['item'] or d['uom']!=o['uom']) and _issues_used_by_sales(d['linked']):
                messagebox.showerror('Edit Invoice',f"{o['item']}: Qty / Rate / Item / UOM cannot be changed because this department stock is already used in Sales.",parent=win); return
        t=totals()
        try:
            conn.execute('BEGIN')
            for d in L:
                for iid in d['linked']:
                    conn.execute('UPDATE issues SET dt=?,note=? WHERE id=?',(ndt,f"Direct Transfer from Purchase Invoice {ninv} [Purchase ID {d['id']}]",iid))
            conn.execute('UPDATE purchases SET dt=?,supplier=?,invoice=?,purchase_type=? WHERE dt=? AND supplier=? AND invoice=?',(ndt,nsup,ninv,nptype,odt,osup,oinv))
            for d in L:
                sp,sc,scu,su=_purchase_storage_fields(d['item'],d['uom'])
                conn.execute('UPDATE purchases SET item=?,brand=?,category=?,pack_size=?,pack_qty=?,pack_capacity_uom=?,uom=?,qty=?,rate=?,gst=?,expiry_date=? WHERE id=?',(d['item'],d['brand'],d['category'],sp,sc,scu,su,d['qty'],d['rate'],d['gst'],d['expiry'],d['id']))
                conn.execute("UPDATE items SET category=? WHERE name=? AND (TRIM(COALESCE(category,''))='' OR UPPER(TRIM(category))='UNCATEGORIZED')",(d['category'],d['item']))
                if d['linked'] and d['uom']!=d['orig']['uom'] and float(d['orig']['qty'] or 0)>0:
                    # V5: Purchase UOM was corrected -> convert the linked department issue rows the same way
                    _ratio=float(d['qty'])/float(d['orig']['qty'])
                    _msr=conn.execute("SELECT COALESCE(NULLIF(uom,''),unit) FROM items WHERE name=?",(d['item'],)).fetchone()
                    _ms=str(_msr[0] or '').upper() if _msr else ''
                    for _iid in d['linked']:
                        _oq=float(conn.execute('SELECT qty FROM issues WHERE id=?',(_iid,)).fetchone()[0] or 0); _nq=round(_oq*_ratio,6)
                        _nb=pack_to_base_qty(_nq,sc,scu,(_ms or su))
                        conn.execute('UPDATE issues SET qty=?,unit=?,pack_size=?,pack_qty=?,uom=?,issue_uom=?,issue_qty_base=? WHERE id=?',(_nq,d['uom'],sp,sc,su,d['uom'],_nb,_iid))
            conn.execute('DELETE FROM purchase_invoice_charges WHERE dt=? AND supplier=? AND invoice=?',(odt,osup,oinv))
            conn.execute('DELETE FROM purchase_invoice_charges WHERE dt=? AND supplier=? AND invoice=?',(ndt,nsup,ninv))
            conn.execute('INSERT INTO purchase_invoice_charges(dt,supplier,invoice,discount_type,discount_value,discount_amount,transport,transport_gst,round_off,total,discount_gst) VALUES(?,?,?,?,?,?,?,?,?,?,?)',(ndt,nsup,ninv,dtype,dval,t[1],tr,tg,ro,t[6],dg))
            conn.execute('UPDATE purchase_invoice_charges SET pay_mode=?,pay_ref=? WHERE dt=? AND supplier=? AND invoice=?',(npmode,npref,ndt,nsup,ninv))
            rebuild_fifo(); rebuild_department_stock_lots(); conn.commit()
        except Exception as exc:
            conn.rollback(); messagebox.showerror('Edit Invoice Error',str(exc),parent=win); return
        sync_purchase_types_and_vendor_transactions()
        try: refresh_purchase_table(); refresh_item_lists(); stock(); show_report(); dashboard()
        except Exception as exc: print('Refresh after purchase edit:',exc)
        win.destroy()
        messagebox.showinfo('Invoice Updated',f'Invoice {ninv} updated ({len(L)} item(s)). Stock, FIFO values, vendor outstanding and dashboard are refreshed.',parent=root)
    bar=ttk.Frame(win); bar.pack(pady=8)
    ttk.Button(bar,text='SAVE INVOICE',command=save_all,style='Save.TButton').pack(side='left',padx=6)
    ttk.Button(bar,text='CANCEL',command=win.destroy).pack(side='left',padx=6)

purchase_tv.bind('<Double-1>',edit_saved_purchase)

purchase_refresh=refresh_purchase_table
sync_purchase_types_and_vendor_transactions(); refresh_purchase_dropdowns(); refresh_purchase_table(); update_purchase_total()

# Photo Invoice Upload - OCR review helper (optional local Tesseract installation)
photo_frame=ttk.Frame(nb,style='Color.TFrame'); nb.add(photo_frame,text='Photo Invoice Upload')
# Discover the usual Windows Tesseract install path even if the app was not launched by the BAT file.
try:
    _tess=r'C:\Program Files\Tesseract-OCR\tesseract.exe'
    if os.path.isfile(_tess):
        import pytesseract
        pytesseract.pytesseract.tesseract_cmd=_tess
except Exception:
    pass
photo_path_var=tk.StringVar(value='')
photo_status_var=tk.StringVar(value='Choose an invoice image. OCR needs Pillow, pytesseract and the Tesseract OCR program installed on this PC.')
photo_header=ttk.LabelFrame(photo_frame,text='1. Upload supplier invoice photo',padding=10); photo_header.pack(fill='x',padx=10,pady=8)
ttk.Label(photo_header,text='Invoice Photo:').grid(row=0,column=0,padx=5,pady=5,sticky='w')
ttk.Entry(photo_header,textvariable=photo_path_var,width=75,state='readonly').grid(row=0,column=1,padx=5,pady=5,sticky='ew')
photo_header.columnconfigure(1,weight=1)
photo_ocr_text=tk.Text(photo_frame,height=16,wrap='word')
photo_ocr_text.pack(fill='both',expand=True,padx=10,pady=5)
ttk.Label(photo_frame,textvariable=photo_status_var,wraplength=1100,style='Color.TLabel').pack(anchor='w',padx=12,pady=4)
def _photo_pick_category(item_name, current=''):
    """Ask the user to map an invoice item to a real Item Category."""
    cats=[str(r[0]).strip() for r in conn.execute("SELECT name FROM categories WHERE trim(COALESCE(name,''))<>'' ORDER BY name")]
    cats=[c for c in cats if c]
    if not cats:
        messagebox.showwarning('Item Category', 'No categories exist yet. Add categories in Item Categories, then retry this invoice.', parent=root)
        return ''
    win=tk.Toplevel(root); win.title('Select Item Category'); win.transient(root); win.grab_set(); win.resizable(False,False)
    ttk.Label(win,text=f'Choose the correct category for: {item_name}',wraplength=420).pack(anchor='w',padx=14,pady=(14,8))
    var=tk.StringVar(value=current if current in cats else cats[0])
    cb=ttk.Combobox(win,textvariable=var,values=cats,state='readonly',width=38); cb.pack(padx=14,pady=4); cb.focus_set()
    result={'value':''}
    def ok():
        result['value']=var.get().strip(); win.destroy()
    def cancel():
        result['value']=''; win.destroy()
    row=ttk.Frame(win); row.pack(pady=12)
    ttk.Button(row,text='USE CATEGORY',command=ok).pack(side='left',padx=5)
    ttk.Button(row,text='LEAVE FOR LATER',command=cancel).pack(side='left',padx=5)
    win.protocol('WM_DELETE_WINDOW',cancel)
    win.bind('<Return>',lambda _e:ok()); win.bind('<Escape>',lambda _e:cancel())
    win.wait_window()
    return result['value']

# ---------- AI reader for HANDWRITTEN / poor-quality invoice photos ----------
# Tesseract/RapidOCR only read clean printed text. Handwriting is read with Claude vision instead.
# Needs internet and an Anthropic API key (env ANTHROPIC_API_KEY or the SET AI KEY button). If it is not
# available the old local OCR is used automatically. The result is converted into the same numbered-line text
# the existing parser/review screen already understands, so nothing is saved without your review.
AI_KEY_FILE=APPDATA/'anthropic_api_key.txt'
AI_MODELS=('claude-sonnet-5-5','claude-sonnet-4-6')
AI_UOMS={'KG','G','LTR','ML','PCS','NOS','PKT','BTL','BOX','BAG','JAR','TIN','CAN','TRAY','SET'}
def _ai_get_key():
    k=os.environ.get('ANTHROPIC_API_KEY','').strip()
    if not k:
        try:
            if AI_KEY_FILE.exists(): k=AI_KEY_FILE.read_text(encoding='utf-8').strip()
        except Exception: k=''
    return k

def _ai_prompt(item_names, vendor_names):
    return (
        "This is a photo of a supplier purchase invoice / bill used by a restaurant in India. It may be HANDWRITTEN, "
        "slanted, or photographed under poor light. Read every line item carefully.\n"
        "Return ONLY one JSON object, no markdown and no commentary, in exactly this shape:\n"
        '{"vendor":"","invoice_no":"","date":"DD-MM-YYYY","items":[{"name":"","qty":0,"uom":"","rate":0,"amount":0}]}\n'
        "Rules:\n"
        "- One entry per line item, in the order written. Never invent lines. Skip total / GST / transport / discount lines.\n"
        "- uom must be one of KG,G,LTR,ML,PCS,NOS,PKT,BTL,BOX,BAG,JAR,TIN,CAN,TRAY,SET, or empty if not written.\n"
        "- rate is the price per ONE uom before GST. Check qty x rate is close to amount; if the handwriting is unclear use that check to decide between similar digits (1/7, 4/9, 5/6, 0/6).\n"
        "- Use null for a number that cannot be read; do not guess wildly.\n"
        "- If a handwritten item name clearly matches one of the ITEM MASTER names below, output that master name EXACTLY; otherwise write the name as read.\n"
        "- If the vendor matches one of the VENDOR names below, output that vendor name exactly.\n"
        "- date as DD-MM-YYYY (the year is normally 2026 if not written).\n\n"
        "VENDOR names: "+"; ".join(vendor_names)+"\n\n"
        "ITEM MASTER names: "+"; ".join(item_names)
    )

def _ai_prepare_image(path):
    from PIL import Image, ImageOps
    import io, base64
    im=Image.open(path); im=ImageOps.exif_transpose(im).convert('RGB')
    im.thumbnail((1800,1800), Image.Resampling.LANCZOS)
    buf=io.BytesIO(); im.save(buf,format='JPEG',quality=90)
    return base64.b64encode(buf.getvalue()).decode('ascii')

def _ai_call(path, key, item_names, vendor_names):
    """Blocking call (run in a worker thread). Returns the parsed JSON dict. Raises RuntimeError with a readable message."""
    import json, urllib.request, urllib.error
    data=_ai_prepare_image(path)
    last=''
    for model in AI_MODELS:
        body={'model':model,'max_tokens':4000,'messages':[{'role':'user','content':[
            {'type':'image','source':{'type':'base64','media_type':'image/jpeg','data':data}},
            {'type':'text','text':_ai_prompt(item_names,vendor_names)}]}]}
        req=urllib.request.Request('https://api.anthropic.com/v1/messages',data=json.dumps(body).encode('utf-8'),
            headers={'x-api-key':key,'anthropic-version':'2023-06-01','content-type':'application/json'})
        try:
            with urllib.request.urlopen(req,timeout=120) as r: resp=json.loads(r.read().decode('utf-8'))
        except urllib.error.HTTPError as e:
            try: detail=json.loads(e.read().decode('utf-8')).get('error',{}).get('message','')
            except Exception: detail=''
            last=f'HTTP {e.code}: {detail}'
            if e.code in (401,403): raise RuntimeError('API key was rejected ('+last+'). Use SET AI KEY to enter a valid key.')
            if e.code in (404,400) and model!=AI_MODELS[-1]: continue
            raise RuntimeError(last)
        except Exception as e:
            raise RuntimeError('Could not reach the AI service (check internet): '+str(e))
        text=''.join(b.get('text','') for b in resp.get('content',[]) if b.get('type')=='text')
        a=text.find('{'); b=text.rfind('}')
        if a<0 or b<=a: raise RuntimeError('AI did not return readable data.')
        return json.loads(text[a:b+1])
    raise RuntimeError(last or 'AI request failed.')

def _ai_json_to_text(d):
    """Convert the AI JSON into the numbered-line text used by _photo_parse_lines / photo_use_header."""
    def num(v):
        try: return float(v)
        except Exception: return None
    lines=[]
    vendor=str(d.get('vendor') or '').strip(); inv=str(d.get('invoice_no') or '').strip(); dt=str(d.get('date') or '').strip()
    if vendor: lines.append(vendor.upper())
    if inv: lines.append('Invoice No: '+inv)
    if dt: lines.append('Date: '+dt)
    n=0
    for it in (d.get('items') or []):
        name=' '.join(str(it.get('name') or '').split())
        if not name: continue
        q=num(it.get('qty')); r=num(it.get('rate')); a=num(it.get('amount'))
        if r is None and a is not None and q: r=a/q
        if q is None and a is not None and r: q=a/r
        if q is None or q<=0: q=1.0
        if r is None: r=0.0
        u=str(it.get('uom') or '').strip().upper()
        n+=1
        qtxt=('%g' % q)
        lines.append(f'{n}_ {name} {qtxt} {u} {r:.2f}' if u in AI_UOMS else f'{n}_ {name} {qtxt} {r:.2f}')
    return '\n'.join(lines), n

def photo_set_ai_key():
    from tkinter import simpledialog
    k=simpledialog.askstring('AI Handwriting Reader','Paste your Anthropic API key (starts with sk-ant-). It is stored only on this PC.',parent=root,show='*')
    if not k or not k.strip(): return
    try:
        AI_KEY_FILE.write_text(k.strip(),encoding='utf-8')
        photo_status_var.set('AI key saved. Click BROWSE PHOTO - handwritten invoices will now be read with AI.')
    except Exception as ex:
        messagebox.showerror('AI Key','Could not save key: '+str(ex),parent=root)

def _photo_ai_start(path, key):
    import threading, queue
    q=queue.Queue()
    items=[r[0] for r in conn.execute("SELECT name FROM items ORDER BY name")]
    vendors=[r[0] for r in conn.execute("SELECT name FROM suppliers ORDER BY name")]
    def work():
        try: q.put(('ok',_ai_call(path,key,items,vendors)))
        except Exception as ex: q.put(('err',str(ex)))
    threading.Thread(target=work,daemon=True).start()
    def poll():
        try: kind,val=q.get_nowait()
        except Exception:
            root.after(300,poll); return
        if photo_path_var.get()!=path: return      # user picked another photo meanwhile
        if kind=='ok':
            try:
                text,count=_ai_json_to_text(val)
                if not count: raise RuntimeError('AI found no item lines in this photo.')
                photo_ocr_text.delete('1.0','end'); photo_ocr_text.insert('1.0',text)
                photo_status_var.set(f'AI read {count} item row(s) (handwriting supported). CHECK every qty and rate in the review screen before saving.')
                root.after(150, photo_use_header)
                return
            except Exception as ex: val=str(ex)
        messagebox.showwarning('AI Handwriting Reader','AI reading failed, using the local OCR instead.\n\n'+str(val),parent=root)
        photo_invoice_upload(path, skip_ai=True)
    root.after(300,poll)

def _save_photo_copy(path):
    """Keep a COPY of every invoice photo picked here (folder invoice_photos next to the database), so the photo can also be
    viewed from the web version / phone. The software used to read the photo and forget it."""
    try:
        if REMOTE_MODE and not any(h in SERVER_URL for h in ('127.0.0.1','localhost')): return   # server is another PC: its folder is not reachable from here
        import shutil as _sh
        folder=BASE/'invoice_photos'; folder.mkdir(exist_ok=True)
        ext=(Path(path).suffix or '.jpg').lower()
        name=datetime.now().strftime('%Y%m%d_%H%M%S_')+secrets.token_hex(3)+ext
        _sh.copy2(path,folder/name)
        conn.execute("INSERT INTO invoice_photos(dt,filename,orig_name,uploaded_by,uploaded_at,source) VALUES(?,?,?,?,?,'DESKTOP')",(today(),name,Path(path).name,SESSION.get('user',''),_now_s()))
        conn.commit()
    except Exception as ex: print('Invoice photo copy:',ex)

def photo_invoice_upload(path=None, skip_ai=False):
    if not path:
        path=filedialog.askopenfilename(title='Select supplier invoice photo',filetypes=[('Invoice images','*.png *.jpg *.jpeg *.bmp *.tif *.tiff'),('All files','*.*')])
    if not path: return
    photo_path_var.set(path); photo_ocr_text.delete('1.0','end')
    if not skip_ai: _save_photo_copy(path)
    globals()['photo_invoice_json_data'] = None
    _key=_ai_get_key()
    if _key and not skip_ai:
        photo_status_var.set('Reading invoice with AI (handwriting supported)... please wait 10-30 seconds.')
        _photo_ai_start(path,_key); return
    photo_status_var.set('New photo selected. Reading invoice with local OCR (printed text only; use SET AI KEY for handwriting)...')
    try:
        from PIL import Image, ImageOps, ImageEnhance, ImageFilter
        import pytesseract
        im=Image.open(path).convert('RGB')
        # New OCR path: try RapidOCR/ONNX first when installed, then use Tesseract.
        # Keep the full image for the OCR engine; cap huge WhatsApp images for speed.
        im.thumbnail((2200, 2200), Image.Resampling.LANCZOS)
        candidates=[]
        try:
            import numpy as np
            from rapidocr_onnxruntime import RapidOCR
            engine=RapidOCR()
            result,_elapsed=engine(np.asarray(im))
            if result:
                # RapidOCR returns boxes and text; sort by vertical position so rows stay ordered.
                ordered=sorted(result,key=lambda r:(round((min(p[1] for p in r[0])+max(p[1] for p in r[0]))/2/12), min(p[0][0],p[2][0])))
                txt='\n'.join(str(r[1]) for r in ordered if len(r)>1 and str(r[1]).strip())
                if txt.strip(): candidates.append((len(_photo_parse_lines(txt))*100 + sum(c.isdigit() for c in txt),txt,len(_photo_parse_lines(txt))))
        except Exception:
            pass
        try:
            gray=ImageOps.grayscale(im)
            enhanced=ImageEnhance.Contrast(gray).enhance(1.8)
            # Only two layouts: normal blocks and sparse text. Avoid the previous slow multi-pass behavior.
            for img,config in [(enhanced,'--oem 3 --psm 6'),(enhanced,'--oem 3 --psm 11')]:
                try:
                    txt=pytesseract.image_to_string(img,config=config)
                    if txt.strip():
                        parsed=_photo_parse_lines(txt)
                        score=(len(parsed)*100) + sum(1 for ln in txt.splitlines() if re.search(r'\d.*\d',ln))
                        candidates.append((score,txt,len(parsed)))
                except Exception:
                    continue
        except Exception:
            pass
        if not candidates:
            raise RuntimeError('No OCR engine returned readable text. Run INSTALL_NEW_OCR.bat for the optional RapidOCR engine, and check Tesseract installation.')
        candidates.sort(key=lambda x:x[0],reverse=True)
        score,extracted,row_count=candidates[0]
        photo_ocr_text.insert('1.0',extracted)
        if row_count:
            photo_status_var.set(f'OCR read {row_count} possible item row(s). Check the text, then review the transferred rows before saving.')
            root.after(150, photo_use_header)
        else:
            photo_status_var.set('OCR could not read the item rows. Opening manual review so you can enter the printed quantities and rates.')
            root.after(100, photo_use_header)
    except Exception as ex:
        photo_ocr_text.insert('1.0','OCR could not read this photo. No stock or purchase records were saved.\n\nTechnical detail: '+str(ex))
        photo_status_var.set('OCR failed. Check Pillow, pytesseract and the Tesseract OCR program installation on this PC.')

def _photo_norm(value):
    return re.sub(r'[^a-z0-9]+','',str(value or '').lower())

def _photo_parse_lines(raw):
    """Parse numbered supplier invoice rows using the UOM as an anchor.

    Important: product names may contain numbers (e.g. Cashew-320,
    Apricot Seedless (200 Grms Each)). Never treat those numbers as quantity.
    Quantity is the number immediately before a recognized UOM; rate is the
    first numeric token after that UOM.
    """
    rows=[]
    unit_map={
        'KG':'KG','KGS':'KG','KE':'KG','KEGS':'KG','KGS.':'KG',
        'G':'G','GM':'G','GMS':'G','GRAM':'G','GRAMS':'G','GRMS':'G',
        'LTR':'LTR','LITRE':'LTR','LITRES':'LTR','LITER':'LTR','LITERS':'LTR',
        'ML':'ML','PCS':'PCS','NOS':'NOS','NO':'NOS',
        'PKT':'PKT','PKTS':'PKT','PACKET':'PKT','PACKETS':'PKT',
        'BTL':'BTL','BTLS':'BTL','BOTTLE':'BTL','BOTTLES':'BTL',
        'BOX':'BOX','BOXES':'BOX','BAG':'BAG','BAGS':'BAG','JAR':'JAR',
        'JARS':'JAR','TIN':'TIN','TINS':'TIN','CAN':'CAN','CANS':'CAN',
        'TRAY':'TRAY','TRAYS':'TRAY','SET':'SET','SETS':'SET'
    }
    num_re=r'(?<![A-Za-z0-9.])\d[\d,]*(?:\.\d{1,3})?(?![A-Za-z0-9.])'
    for original in raw.splitlines():
        line=' '.join(original.replace('\t',' ').split())
        m=re.match(r'^\s*(\d{1,2})\s*[_.)\-:| ]+\s*(.*?)\s*$',line)
        if not m: continue
        body=m.group(2).strip()
        # Locate recognized UOM tokens and use the quantity directly before it.
        umatches=list(re.finditer(r'(?i)(?<![A-Za-z])('+'|'.join(sorted(map(re.escape,unit_map),key=len,reverse=True))+r')(?![A-Za-z])',body))
        chosen=None
        for um in umatches:
            before=body[:um.start()]
            tail_after_unit=body[um.end():]
            # Ignore descriptive pack-size text inside the item name, e.g. '(200 Grms Each)'.
            if re.match(r'(?is)^\s*Each\b',tail_after_unit) and ('(' in before and before.rfind('(')>before.rfind(')')):
                continue
            nums=list(re.finditer(num_re,before))
            if not nums: continue
            qmatch=nums[-1]
            # Ensure text between quantity and UOM contains only punctuation/OCR separators.
            between=before[qmatch.end():]
            if len(between.strip(' _|[]()'))>0: continue
            tail=tail_after_unit
            price_matches=list(re.finditer(num_re,tail))
            if not price_matches: continue
            # OCR can insert a pipe after the UOM; first numeric token after UOM is rate.
            rate_match=price_matches[0]
            name=before[:qmatch.start()].strip(' _|.-')
            # Keep numeric product identifiers such as Cashew-320 in the name;
            # the quantity is removed only when it sits immediately before the UOM.
            if len(name)<2: continue
            try:
                qty=float(qmatch.group(0).replace(',',''))
                rate=float(rate_match.group(0).replace(',',''))
            except Exception: continue
            if qty<=0 or rate<0 or rate>10000000: continue
            unit=unit_map[um.group(1).upper()]
            chosen={'name':name,'qty':qty,'uom':unit,'rate':rate,'raw':line}
            break
        # Fallback for OCR rows where UOM was omitted from the row (common in invoices).
        # Example: "5_Red Chilli flakes 2.000 390.00 | 780.00 | 2.50|2.50|0.00 819.09".
        # Use the first standalone numeric token after the item name as Qty and the next as Rate,
        # but reject number tokens inside a parenthesized product description.
        if chosen is None:
            tail_match=re.match(r'^\s*(.*?)\s+([0-9][0-9,]*\.?[0-9]*)\s+([0-9][0-9,]*\.?[0-9]*)(?:\s|\||$)(.*)$',body)
            if tail_match:
                name=tail_match.group(1).strip(' _|.-')
                try:
                    qty=float(tail_match.group(2).replace(',',''))
                    rate=float(tail_match.group(3).replace(',',''))
                except Exception:
                    qty=0; rate=-1
                # Avoid treating parenthetical pack-size values as quantity.
                if len(name)>=2 and not (name.count('(')>name.count(')')) and 0<qty<=100000 and 0<=rate<=10000000:
                    # The remaining columns commonly contain line amount/tax percentages.
                    # Qty × rate should be consistent with a nearby line extension if one exists.
                    rest=tail_match.group(4)
                    following=[]
                    for nm in re.finditer(num_re,rest):
                        try: following.append(float(nm.group(0).replace(',','')))
                        except Exception: pass
                    ext=qty*rate
                    if not following or any(abs(v-ext)<=max(2.0,ext*0.03) for v in following[:3]):
                        chosen={'name':name,'qty':qty,'uom':'LOOSE','rate':rate,'raw':line}
        if chosen is None:
            continue
        rows.append(chosen)
    # Handwritten bills often place item names and handwritten Qty/Rate on separate lines.
    # Pair each numbered item label with the next numeric line before the next item label.
    if not rows:
        lines=[' '.join(x.replace('\t',' ').split()) for x in raw.splitlines()]
        item_marks=[]
        for idx,line in enumerate(lines):
            mm=re.match(r'^\s*(\d{1,2})\s*[.)|:_-]+\s*(.*?)\s*$',line)
            if not mm: continue
            name=mm.group(2).strip(' .,_-|')
            norm=_photo_norm(name)
            if len(norm)<3 or norm in {'particulars','amount','total','qty','rate','invoice'}: continue
            item_marks.append((idx,name))
        for pos,(idx,name) in enumerate(item_marks):
            end=item_marks[pos+1][0] if pos+1<len(item_marks) else min(len(lines),idx+5)
            nearby=' '.join(lines[idx+1:end])
            # Qty and rate are usually written as "15Kg 200" or "10 kg 100".
            qm=re.search(r'(?i)(?<![\w.])(\d+(?:[.,]\d{1,3})?)\s*(?:kg|kgs|kga|ka|k4|ke|g|gm|gms|ltr|l|ml|pcs|nos)?\s*(?:[/|,:;_-]\s*)+(\d+(?:[.,]\d{1,2})?)',nearby)
            if not qm:
                qm=re.search(r'(?i)(?<![\w.])(\d+(?:[.,]\d{1,3})?)\s*(kg|kgs|kga|ka|k4|ke|g|gm|gms|ltr|l|ml|pcs|nos)\s+(\d+(?:[.,]\d{1,2})?)',nearby)
                if qm: qtxt,utxt,rtxt=qm.group(1),qm.group(2),qm.group(3)
                else: continue
            else: qtxt,rtxt=qm.group(1),qm.group(2); utxt='kg' if re.search(r'(?i)kg|kga|\bke\b',nearby) else 'kg'
            try: qty=float(qtxt.replace(',','.')); rate=float(rtxt.replace(',','.'))
            except Exception: continue
            if qty<=0 or rate<0: continue
            unit='KG' if str(utxt).lower() in {'kg','kgs','kga','ka','k4','ke'} else {'g':'G','gm':'G','gms':'G','ltr':'LTR','l':'LTR','ml':'ML','pcs':'PCS','nos':'NOS'}.get(str(utxt).lower(),'KG')
            rows.append({'name':name,'qty':qty,'uom':unit,'rate':rate,'raw':name+' '+qtxt+' '+unit+' '+rtxt})
    unique=[]; seen=set()
    for r in rows:
        key=(_photo_norm(r['name']),r['qty'],r['uom'],r['rate'])
        if key not in seen: unique.append(r); seen.add(key)
    return unique

def _photo_manual_rows(raw):
    """Manual review fallback for numbered handwritten invoice lines.
    Never guesses quantity/rate; blank quantity skips that line.
    """
    names=[]
    for line in raw.splitlines():
        m=re.match(r'^\s*(\d{1,2})\s*[.)|:_-]+\s*(.*?)\s*$', line)
        if not m: continue
        name=re.sub(r'[^A-Za-z &()./-]',' ',m.group(2)).strip(' .,-_')
        name=re.sub(r'\s+',' ',name)
        if len(name)>=3 and name.upper() not in {'PARTICULARS','AMOUNT','TOTAL','QTY','RATE'}:
            if _photo_norm(name) not in {_photo_norm(x) for x in names}: names.append(name)
    if not names:
        messagebox.showwarning('Manual Invoice Review','OCR did not detect item names. Please use a clear photo or enter items directly in Purchase Entry.', parent=root)
        return []
    win=tk.Toplevel(root); win.title('Handwritten Invoice - Verify Items'); win.geometry('650x360'); win.transient(root); win.grab_set()
    ttk.Label(win,text='Enter values exactly as printed. Leave Qty blank to skip an item.',wraplength=610).pack(anchor='w',padx=10,pady=8)
    holder=ttk.Frame(win); holder.pack(fill='both',expand=True,padx=10)
    for c,h in enumerate(('Item Name','Qty','UOM','Rate')): ttk.Label(holder,text=h).grid(row=0,column=c,padx=4,pady=4,sticky='w')
    entries=[]
    for i,name in enumerate(names[:12],start=1):
        en=ttk.Entry(holder,width=34); en.insert(0,name); en.grid(row=i,column=0,padx=4,pady=3,sticky='ew')
        q=ttk.Entry(holder,width=9); q.grid(row=i,column=1,padx=4,pady=3)
        u=ttk.Combobox(holder,width=8,values=['KG','G','LTR','ML','PCS','NOS','PKT','LOOSE'],state='normal'); u.set('KG'); u.grid(row=i,column=2,padx=4,pady=3)
        r=ttk.Entry(holder,width=10); r.grid(row=i,column=3,padx=4,pady=3)
        entries.append((en,q,u,r))
    result=[]
    def submit():
        for en,q,u,r in entries:
            name=en.get().strip()
            if not name or not q.get().strip(): continue
            try: qty=float(q.get().replace(',','')); rate=float(r.get().replace(',',''))
            except Exception:
                messagebox.showerror('Check Qty / Rate','Enter numeric Qty and Rate, or leave Qty blank to skip.',parent=win); return
            if qty<=0 or rate<0:
                messagebox.showerror('Check Qty / Rate','Qty must be above zero and Rate cannot be negative.',parent=win); return
            result.append({'name':name,'qty':qty,'uom':(u.get().strip().upper() or 'KG'),'rate':rate,'raw':f'{name} {qty} {u.get()} {rate}'})
        win.destroy()
    buttons=ttk.Frame(win); buttons.pack(pady=8)
    ttk.Button(buttons,text='USE VERIFIED ITEMS',command=submit).pack(side='left',padx=6)
    ttk.Button(buttons,text='CANCEL',command=win.destroy).pack(side='left',padx=6)
    win.wait_window()
    return result

def photo_use_header():
    raw=photo_ocr_text.get('1.0','end').strip()
    if not raw or not photo_path_var.get():
        messagebox.showwarning('Photo Invoice Upload','Upload a photo and review the extracted text first.'); return
    # Parse the invoice header first. OCR results are always reviewable before saving.
    date_value=''
    date_text=re.sub(r'(?<=\d)\s*[-/.]\s*(?=\d)', '-', raw)
    dm=re.search(r'\bDate\s*[:.-]?\s*(\d{1,2})-(\d{1,2})-(\d{4})\b',date_text,re.I)
    if not dm:
        dm=re.search(r'\b(\d{1,2})-(\d{1,2})-(\d{4})\b',date_text)
    if dm:
        date_value=f'{dm.group(3)}-{int(dm.group(2)):02d}-{int(dm.group(1)):02d}'
    else:
        dm=re.search(r'\b(\d{4})-(\d{2})-(\d{2})\b',date_text)
        if dm: date_value=dm.group(0)
    if date_value:
        purchase_es['dt'].delete(0,'end'); purchase_es['dt'].insert(0,date_value)
    supplier_names=[r[0] for r in conn.execute('SELECT name FROM suppliers ORDER BY name')]
    vendor=''
    norm_raw=_photo_norm(raw)
    for candidate in supplier_names:
        cn=_photo_norm(candidate)
        if cn and cn in norm_raw:
            vendor=candidate; break
    if not vendor and supplier_names:
        # OCR may distort letters; compare OCR tokens to Vendor Master names conservatively.
        import difflib
        raw_tokens=re.findall(r'[A-Za-z]{2,}',raw.lower())
        raw_compact=' '.join(raw_tokens)
        scored=[]
        for candidate in supplier_names:
            words=[w for w in re.findall(r'[A-Za-z]{2,}',candidate.lower())]
            if not words: continue
            matched=sum(1 for w in words if any(difflib.SequenceMatcher(None,w,t).ratio()>=0.72 for t in raw_tokens))
            score=matched/len(words)
            if score>=0.66: scored.append((score,candidate))
        if scored:
            scored.sort(reverse=True); vendor=scored[0][1]
    # OCR often reads the supplier name as a standalone heading (e.g. AROMA SPICES)
    # rather than matching an existing supplier master entry.
    if not vendor:
        vm=re.search(r"(?im)^\s*([A-Z][A-Z0-9 &.-]{2,})\s*$", raw)
        if vm:
            candidate=vm.group(1).strip()
            if candidate.upper() not in {'TAX INVOICE','CUSTOMER','ADDRESS','PHONE','GSTIN','PAN','DATE','TOTAL','DISCOUNT','TRANSPORT'}:
                vendor=candidate.title()
    if vendor:
        existing=[r[0] for r in conn.execute('SELECT name FROM suppliers ORDER BY name')]
        matched=next((n for n in existing if _photo_norm(n)==_photo_norm(vendor)),None)
        if matched:
            vendor=matched
        else:
            if messagebox.askyesno('Add Vendor Master',f'Vendor "{vendor}" was not found in Vendor Master. Add this vendor now?',parent=root):
                try:
                    conn.execute('INSERT OR IGNORE INTO suppliers(name,phone,opening_balance) VALUES(?,?,0)',(vendor,''))
                    conn.commit()
                    refresh_purchase_dropdowns()
                except Exception:
                    conn.rollback()
        if vendor in [r[0] for r in conn.execute('SELECT name FROM suppliers')]:
            purchase_es['supplier'].set(vendor)
    im=re.search(r'\b(?:invoice\s*(?:no\.?|number|#)|inv\.?\s*(?:no\.?|number|#)|bill\s*(?:no\.?|number|#))\s*[:.-]?\s*([A-Z0-9][A-Z0-9/-]{1,})',raw,re.I)
    invoice_number=im.group(1).strip('.,') if im else ''
    if not invoice_number:
        # Do not invent an invoice number when OCR only contains blank Quote/PO fields.
        from tkinter import simpledialog
        invoice_number=simpledialog.askstring('Invoice Number','Invoice number was not detected clearly. Enter the number printed on the invoice (or leave blank to fill it manually later):',parent=root) or ''
    if invoice_number:
        purchase_es['invoice'].delete(0,'end'); purchase_es['invoice'].insert(0,invoice_number)
    rows=_photo_parse_lines(raw)
    if not rows:
        rows=_photo_manual_rows(raw)
        if not rows: return
    gst_default=5.0 if re.search(r'\bCGST\b',raw,re.I) and re.search(r'\bSGST\b',raw,re.I) else 0.0
    # Build explicit JSON data from the OCR result, including rows that need a new Item Master record.
    invoice_json={'vendor':vendor,'invoice_date':date_value,'invoice_number':invoice_number,'items':[]}
    for row in rows:
        pct=re.findall(r'(?<![\d.])(\d{1,2}(?:\.\d{1,2})?)\s*%',row['raw'])
        gst=gst_default
        if len(pct)>=2:
            try: gst=float(pct[0])+float(pct[1])
            except Exception: pass
        invoice_json['items'].append({'item_name':row['name'],'quantity':row['qty'],'purchase_uom':row['uom'],'rate':row['rate'],'gst_percent':gst,'amount_before_gst':round(row['qty']*row['rate'],2),'source_text':row['raw']})
    global photo_invoice_json_data
    photo_invoice_json_data=invoice_json
    if not rows:
        nb.select(purchase_entry_frame)
        messagebox.showwarning('Photo Invoice','Header fields were transferred if found, but item rows could not be parsed safely. Review OCR text and correct it before retrying. No item rows were added.')
        return
    master_items=[r[0] for r in conn.execute('SELECT name FROM items ORDER BY name')]
    import difflib
    added=[]; unmatched=[]; created=[]
    existing_keys={(str(x[0]).lower(),float(x[3]),str(x[4]).upper(),float(x[5])) for x in cart}
    for row in rows:
        n=_photo_norm(row['name'])
        exact=[x for x in master_items if _photo_norm(x)==n]
        candidates=exact or [x for x in master_items if n and (_photo_norm(x) in n or n in _photo_norm(x))]
        if not candidates and master_items:
            candidates=difflib.get_close_matches(row['name'],master_items,n=1,cutoff=0.88)
        if not candidates:
            # Do not silently create unknown items under UNCATEGORIZED; ask for their category.
            if messagebox.askyesno('New Item Master Item',
                    f'"{row["name"]}" is not in Item Master.\n\nCreate a new Item Master record? You will choose its category next.'):
                chosen_category=_photo_pick_category(row['name'])
                if not chosen_category:
                    unmatched.append(f'{row["name"]} (category not selected; not created)')
                    continue
                try:
                    conn.execute("INSERT INTO items(name,department,brand,category,pack_size,pack_qty,pack_capacity_uom,uom,unit,gst,min_stock,min_stock_unit) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                                 (row['name'],'','',chosen_category,'LOOSE',1,row['uom'],row['uom'],row['uom'],gst_default,0,row['uom']))
                    conn.commit()
                    master_items.append(row['name']); candidates=[row['name']]; created.append(row['name'])
                    refresh_items(); refresh_item_lists(); refresh_purchase_dropdowns()
                except Exception as ex:
                    conn.rollback()
                    unmatched.append(f'{row["name"]} (Item Master creation failed: {ex})')
                    continue
            else:
                unmatched.append(row['name'])
                continue
        item=candidates[0]
        key=(item.lower(),row['qty'],row['uom'],row['rate'])
        if key in existing_keys: continue
        purchase_es['item'].set(item); purchase_fill_item()
        # Item Master is the source of truth. Ask to classify records currently marked UNCATEGORIZED.
        master_cat_row=conn.execute("SELECT COALESCE(category,'') FROM items WHERE name=?",(item,)).fetchone()
        master_cat=(master_cat_row[0] or '').strip() if master_cat_row else ''
        if not master_cat or master_cat.upper()=='UNCATEGORIZED':
            chosen_category=_photo_pick_category(item, master_cat)
            if chosen_category:
                try:
                    conn.execute("UPDATE items SET category=? WHERE name=?",(chosen_category,item)); conn.commit()
                    purchase_es['category'].set(chosen_category)
                except Exception:
                    conn.rollback()
        else:
            purchase_es['category'].set(master_cat)
        brand=purchase_es['brand'].get().strip(); cat=purchase_es['category'].get().strip()
        master_uom=purchase_es['uom'].get().strip().upper()
        allowed=[str(x).upper() for x in purchase_es['uom']['values']]
        use_uom=row['uom'] if row['uom'] and row['uom'] in allowed else (master_uom or row['uom'] or 'LOOSE')
        pct=re.findall(r'(?<![\d.])(\d{1,2}(?:\.\d{1,2})?)\s*%',row['raw'])
        gst=gst_default
        if len(pct)>=2:
            try: gst=float(pct[0])+float(pct[1])
            except Exception: pass
        # OCR transfer must not open any department popup. Department quantities
        # are entered directly into the inline table cells after all rows are loaded.
        alloc={}
        direct='NO'
        amount=row['qty']*row['rate']*(1+gst/100)
        line=(item,brand,cat,row['qty'],use_uom,row['rate'],gst,'',direct,alloc,amount)
        cart.append(line)
        purchase_cart.insert('','end',values=purchase_cart_values(line))
        line_issue_allocations.pop(item,None)
        added.append(item); existing_keys.add(key)
    purchase_row_clear(); update_purchase_total()
    nb.select(purchase_entry_frame)
    warnings=[]
    if not purchase_es['supplier'].get().strip(): warnings.append('Vendor was not selected; select it manually.')
    if not purchase_es['invoice'].get().strip(): warnings.append('Invoice number was not entered; enter it manually before saving.')
    if unmatched: warnings.append('Items not transferred: '+', '.join(unmatched))
    totals=re.findall(r'\b(?:Net Amount|Grand Total|Total)\s*[:₹ ]*([\d,]+\.\d{2})',raw,re.I)
    note=f'JSON created with {len(invoice_json["items"])} item row(s). Transferred {len(added)} row(s) to Purchase Entry.'
    if created: note+='\\n\\nNew Item Master records created: '+', '.join(created)
    if warnings: note+='\\n\\n'+'\\n'.join(warnings)
    if totals: note+='\\n\\nOCR printed total(s): '+', '.join(totals)+'. Compare these against Purchase Entry before saving.'
    note+='\\n\\nPlease verify vendor, date, invoice number, quantity, UOM, rate, GST and totals. Nothing is saved as a purchase until you click SAVE INVOICE.'
    messagebox.showinfo('Photo Invoice → JSON → Purchase Entry',note)

def photo_show_json():
    data=globals().get('photo_invoice_json_data')
    if not data:
        raw=photo_ocr_text.get('1.0','end').strip()
        if not raw:
            messagebox.showinfo('Invoice JSON','Choose an invoice photo and make sure OCR text is visible first.')
            return
        # Always create a reviewable JSON preview from the OCR text, independent of transfer state.
        date_value=''
        dm=re.search(r'\bDate\s*[:.-]?\s*(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})\b',raw,re.I)
        if dm: date_value=f'{dm.group(3)}-{int(dm.group(2)):02d}-{int(dm.group(1)):02d}'
        im=re.search(r'\b(?:invoice|inv\.?|bill)\s*(?:no\.?|number|#)\s*[:.-]?\s*([A-Z0-9][A-Z0-9/-]{1,})',raw,re.I)
        parsed=_photo_parse_lines(raw)
        data={'vendor':'','invoice_date':date_value,'invoice_number':im.group(1).strip('.,') if im else '',
              'items':[{'item_name':r['name'],'quantity':r['qty'],'purchase_uom':r['uom'],'rate':r['rate'],
                        'amount_before_gst':round(r['qty']*r['rate'],2),'source_text':r['raw']} for r in parsed],
              'ocr_text':raw}
        globals()['photo_invoice_json_data']=data
    win=tk.Toplevel(root); win.title('OCR Invoice JSON Data'); win.geometry('850x600')
    box=tk.Text(win,wrap='none'); box.pack(fill='both',expand=True,padx=8,pady=8)
    box.insert('1.0',json.dumps(data,ensure_ascii=False,indent=2))
    box.configure(state='disabled')
    ttk.Button(win,text='CLOSE',command=win.destroy).pack(pady=6)

ttk.Button(photo_header,text='BROWSE PHOTO',command=photo_invoice_upload,style='Save.TButton').grid(row=0,column=2,padx=5,pady=5)
ttk.Button(photo_header,text='SET AI KEY (HANDWRITING)',command=photo_set_ai_key,style='Color.TButton').grid(row=0,column=3,padx=5,pady=5)
photo_actions=ttk.Frame(photo_frame); photo_actions.pack(pady=6)
def photo_use_header_safe():
    try:
        photo_use_header()
    except Exception as ex:
        import traceback
        messagebox.showerror('Photo Invoice Transfer Error', 'Purchase Entry transfer failed. No invoice was saved.\n\nError: '+str(ex)+'\n\nPlease send this error text for the exact fix.')
        try:
            with open(os.path.join(os.path.dirname(__file__),'photo_invoice_error.txt'),'w',encoding='utf-8') as fh:
                fh.write(traceback.format_exc())
        except Exception:
            pass

ttk.Button(photo_actions,text='USE VERIFIED DATE IN PURCHASE ENTRY',command=photo_use_header_safe,style='Color.TButton').pack(side='left',padx=5)
ttk.Button(photo_actions,text='VIEW JSON DATA',command=photo_show_json).pack(side='left',padx=5)
def photo_clear_upload():
    # Clear only the photo/OCR workspace. Preserve the Purchase Entry date and all purchase data.
    photo_path_var.set('')
    photo_ocr_text.delete('1.0','end')
    globals()['photo_invoice_json_data'] = None
    photo_status_var.set('Photo/OCR cleared. Purchase Entry date and existing data were not changed.')

ttk.Button(photo_actions,text='CLEAR PHOTO / OCR TEXT',command=photo_clear_upload).pack(side='left',padx=5)

# Stock Issue - MULTIPLE ITEMS for the same Department in one batch
# Issue Unit is kept in the Item Master Purchase UOM (e.g. TIN/BTL/PKT),
# matching closing stock display. The stored base quantity is converted automatically.
# Pack conversion is automatic from Item Master; staff never re-enters Pack Size here.
f=ttk.Frame(nb); nb.add(f,text='Dispatch'); form=ttk.Frame(f); form.pack(pady=8)
issue_es={}
head=ttk.Frame(f); head.pack(pady=5)
for col,(k,l) in enumerate([('dt','Dispatch Date (YYYY-MM-DD)'),('department','Dispatch To (Internal Store)')]):
    ttk.Label(head,text=l).grid(row=0,column=col*2,padx=5,pady=3)
    e=ttk.Entry(head,width=20) if k=='dt' else ttk.Combobox(head,width=24,state='readonly')
    e.grid(row=0,column=col*2+1,padx=5,pady=3); issue_es[k]=e
issue_es['dt'].insert(0,today())
# ======================= CENTRAL STORE: dispatch details, challan, received =======================
disp_es={}
dinfo=ttk.LabelFrame(f,text='DISPATCH DETAILS  -  vehicle, driver and time   (* required)',padding=6); dinfo.pack(fill='x',padx=10,pady=(2,4))
for _i,(_k,_l,_w) in enumerate([('vehicle_no','Vehicle No *',16),('driver','Driver Name',18),('driver_phone','Driver Phone',14),('dispatch_time','Dispatch Time (HH:MM) *',8),('remarks','Remarks',28)]):
    ttk.Label(dinfo,text=_l).grid(row=0,column=_i*2,padx=4,pady=3,sticky='e')
    _e=ttk.Combobox(dinfo,width=_w) if _k in ('vehicle_no','driver') else ttk.Entry(dinfo,width=_w)
    _e.grid(row=0,column=_i*2+1,padx=4,pady=3); disp_es[_k]=_e
def _now_hm(): return datetime.now().strftime('%H:%M')
disp_es['dispatch_time'].insert(0,_now_hm())
def _refresh_dispatch_lists(*_):
    try:
        disp_es['vehicle_no']['values']=[r[0] for r in conn.execute("SELECT DISTINCT vehicle_no FROM dispatches WHERE COALESCE(vehicle_no,'')<>'' ORDER BY vehicle_no LIMIT 80")]
        disp_es['driver']['values']=[r[0] for r in conn.execute("SELECT DISTINCT driver FROM dispatches WHERE COALESCE(driver,'')<>'' ORDER BY driver LIMIT 80")]
    except Exception: pass
def _autofill_driver(*_):
    v=disp_es['vehicle_no'].get().strip().upper()
    if not v: return
    try: r=conn.execute("SELECT driver,driver_phone FROM dispatches WHERE UPPER(vehicle_no)=? ORDER BY id DESC LIMIT 1",(v,)).fetchone()
    except Exception: r=None
    if r:
        if not disp_es['driver'].get().strip(): disp_es['driver'].insert(0,r[0] or '')
        if not disp_es['driver_phone'].get().strip(): disp_es['driver_phone'].insert(0,r[1] or '')
disp_es['vehicle_no'].bind('<<ComboboxSelected>>',_autofill_driver); disp_es['vehicle_no'].bind('<FocusOut>',_autofill_driver,add='+')
_refresh_dispatch_lists()

rowf=ttk.LabelFrame(f,text='Add Item to Dispatch',padding=8); rowf.pack(fill='x',padx=10,pady=5)
# Issue model: Item Master is the source of truth for Stock UOM; Issue Unit may differ (BOX/BTL/LTR/ML/KG/G/etc.),
# enter Issue Qty, and enter Pack Size only when the chosen Issue Unit is a pack/container.
issue_fields=[('item','Item'),('brand','Brand'),('qty','Issue Qty'),('issue_uom','Issue Unit'),('uom','Stock UOM'),('note','Note')]
for i,(k,l) in enumerate(issue_fields):
    ttk.Label(rowf,text=l).grid(row=0,column=i*2,padx=4,pady=3,sticky='e')
    if k in ('item','brand','issue_uom','uom'):
        e=ttk.Combobox(rowf,width=15,state='normal' if k=='item' else 'readonly')
    else:
        e=ttk.Entry(rowf,width=15)
    e.grid(row=0,column=i*2+1,padx=4,pady=3); issue_es[k]=e
issue_es['uom']['values']=uoms
issue_cart=[]
issue_cart_tv=ttk.Treeview(f,columns=('item','brand','opening_qty','qty','issue_uom','uom','fifo','amount','closing_qty','closing_value','note'),show='headings',height=6)
for k,l,w in [('item','Item',150),('brand','Brand',110),('opening_qty','Opening Qty',120),('qty','Issue Qty',75),('issue_uom','Issue Unit',90),('uom','Stock UOM',80),('fifo','FIFO Rate',105),('amount','Issue Amount',105),('closing_qty','Closing Qty',120),('closing_value','Closing Value',110),('note','Note',140)]:
    issue_cart_tv.heading(k,text=l); issue_cart_tv.column(k,width=w)
issue_cart_tv.pack(fill='x',padx=10,pady=5)
issue_total_lbl=ttk.Label(f,text='Batch Items: 0',font=('Segoe UI',10,'bold')); issue_total_lbl.pack(anchor='w',padx=12,pady=3)
issue_fifo_preview_lbl=ttk.Label(f,text='FIFO Rate: ₹0.00 | Issue Amount: ₹0.00',font=('Segoe UI',10,'bold')); issue_fifo_preview_lbl.pack(anchor='w',padx=12,pady=3)
issue_selected=[None]

def item_info(item):
    # Resolve the base/stock UOM safely. Older imported items may have an
    # empty Item Master UOM even though the opening-stock/purchase row has it.
    row=conn.execute("SELECT pack_size,COALESCE(pack_qty,1),COALESCE(NULLIF(uom,''),unit) FROM items WHERE name=?",(item,)).fetchone()
    if not row:
        return None
    pack,cap,base=row
    base=str(base or '').strip().upper()
    if not base:
        r=conn.execute("SELECT COALESCE(NULLIF(uom,''),NULLIF(pack_capacity_uom,''),NULLIF(unit,'')) FROM opening_stock WHERE item=? AND COALESCE(NULLIF(uom,''),NULLIF(pack_capacity_uom,''),NULLIF(unit,''))<>'' ORDER BY dt DESC,id DESC LIMIT 1",(item,)).fetchone()
        if r and r[0]:
            base=str(r[0]).strip().upper()
        else:
            r=conn.execute("SELECT COALESCE(NULLIF(uom,''),NULLIF(pack_capacity_uom,'')) FROM purchases WHERE item=? AND COALESCE(NULLIF(uom,''),NULLIF(pack_capacity_uom,''))<>'' ORDER BY dt DESC,id DESC LIMIT 1",(item,)).fetchone()
            if r and r[0]:
                base=str(r[0]).strip().upper()
    return (pack,cap,base)

def issue_refresh_dropdowns(*_):
    deps=[r[0] for r in conn.execute('SELECT name FROM departments ORDER BY name')]
    items=[r[0] for r in conn.execute('SELECT name FROM items ORDER BY name')]
    issue_es['department']['values']=deps; issue_es['item']['values']=items
    item=issue_es['item'].get().strip(); info=item_info(item) if item else None
    if info:
        purchase_unit,_,base_uom=info
        base=str(base_uom or '').strip().upper()
        # Show/allow only the Item Master purchase UOM for issuing.
        # Example: 1 TIN of 560 G is entered/stored as 1 TIN; only internal stock
        # costing converts it to 560 G. This avoids confusing staff with base UOM.
        issue_unit=str(purchase_unit or base or '').strip().upper()
        issue_es['issue_uom']['values']=[issue_unit] if issue_unit else []
        issue_es['issue_uom'].set(issue_unit)
        issue_es['uom']['values']=uoms
        issue_es['uom'].set(base)
        brow=conn.execute("SELECT COALESCE(brand,'') FROM items WHERE name=?",(item,)).fetchone()
        item_brand=str(brow[0] or '') if brow else ''
        vbrands=[r[0] for r in conn.execute("SELECT DISTINCT brand FROM item_vendors WHERE item=? AND COALESCE(brand,'')<>'' ORDER BY brand",(item,))]
        issue_es['brand']['values']=vbrands or ([item_brand] if item_brand else [])
        issue_es['brand'].set(item_brand or (vbrands[0] if len(vbrands)==1 else ''))
    else:
        issue_es['issue_uom']['values']=[]
        issue_es['uom']['values']=uoms
def issue_base_qty(item, qty, issue_uom, pack_size=None):
    q=float(qty or 0); iu=str(issue_uom or '').strip().upper()
    info=item_info(item); purchase_unit=str(info[0] if info else '').strip().upper(); pack_capacity=float(info[1] or 1) if info else 1.0
    base=str(info[2] if info else '').strip().upper()
    # For legacy records with no Item Master base UOM, the entered wastage/issue
    # unit is already the stored stock unit. Do not crash during startup.
    if not base and iu:
        return q
    if iu==base: return q
    # Explicit mass/volume units always convert directly; never apply a packet's
    # capacity when the operator entered KG/G/LTR/ML as the issue unit.
    if {iu,base}=={'KG','G'}: return q*uom_multiplier(iu,base)
    if {iu,base}=={'LTR','ML'}: return q*uom_multiplier(iu,base)
    # If the issue unit is the Item Master purchase unit (e.g. BTL),
    # automatically apply the stored capacity (e.g. 500 ML per BTL).
    if purchase_unit and iu==purchase_unit:
        cap_uom=conn.execute("SELECT COALESCE(pack_capacity_uom,'') FROM items WHERE name=?",(item,)).fetchone()[0] or base
        return q*pack_capacity*uom_multiplier(cap_uom,base)
    # Backward compatibility for old issue records/manual pack values.
    try: size=float(pack_size or 0)
    except Exception: size=0
    if size>0: return q*size
    raise ValueError(f'Cannot convert {iu} to {base} for {item}. Set the Item Master Pack Size/Capacity.')

def qty_to_base(item, qty, issue_uom, pack_size=None):
    return issue_base_qty(item,qty,issue_uom,pack_size)

def base_to_packs(item, base_qty):
    info=item_info(item); cap=float(info[1] or 1) if info else 1.0; return float(base_qty)/cap if cap else float(base_qty)

def _baseline_meta(item):
    try:
        r=conn.execute("SELECT baseline_dt,COALESCE(opening_cutoff_id,0),COALESCE(purchase_cutoff_id,0),COALESCE(issue_cutoff_id,0),COALESCE(wastage_cutoff_id,0) FROM stock_baselines WHERE lower(trim(item))=lower(trim(?))",(item,)).fetchone()
        return (str(r[0]) if r and r[0] else '', int(r[1] or 0), int(r[2] or 0), int(r[3] or 0), int(r[4] or 0)) if r else ('',0,0,0,0)
    except Exception:
        return ('',0,0,0,0)

def _baseline_dt(item):
    return _baseline_meta(item)[0]

def _lot_base_and_rate(qty, rate, pack_qty, capacity_uom, row_uom, pack_type, base_uom):
    """Normalize a purchase/opening lot using its actual entered UOM.
    If the row was entered directly in KG while Item Master says PKT/500 G,
    use KG -> G (1000), not the packet's 500 G capacity.
    """
    q=float(qty or 0); r=float(rate or 0); cap=float(pack_qty or 1)
    ru=str(row_uom or '').strip().upper(); cu=str(capacity_uom or '').strip().upper(); bu=str(base_uom or '').strip().upper(); pt=str(pack_type or '').strip().upper()
    direct = pt in ('','LOOSE') or (ru and ru != cu and {ru,bu} in ({'KG','G'},{'LTR','ML'}))
    if direct:
        mult=uom_multiplier(ru or bu,bu)
        base=q*mult
        return base, (r/mult if mult else r)
    mult=uom_multiplier(cu or bu,bu)
    base=q*cap*mult
    return base, (r/(cap*mult) if cap*mult else r)

def fifo_lots(item):
    lots=[]
    info=item_info(item); baseu=info[2] if info else ''; pack=info[0] if info else ''
    base_dt,open_cut,purch_cut,issue_cut,waste_cut=_baseline_meta(item)
    oq="SELECT id,dt,qty,rate,COALESCE(pack_qty,1),COALESCE(NULLIF(pack_capacity_uom,''),uom),COALESCE(NULLIF(uom,''),unit),COALESCE(NULLIF(pack_size,''),'LOOSE') FROM opening_stock WHERE item=?"
    op=(item,)
    pq="SELECT id,dt,qty,rate,COALESCE(pack_qty,1),COALESCE(NULLIF(pack_capacity_uom,''),uom),COALESCE(NULLIF(uom,''),''),COALESCE(NULLIF(pack_size,''),'LOOSE') FROM purchases WHERE item=?"
    pp=(item,)
    if base_dt and open_cut:
        oq += " AND id>?"; op=(item,open_cut)
        pq += " AND id>?"; pp=(item,purch_cut)
    elif base_dt:
        oq += " AND dt>=?"; op=(item,base_dt)
        pq += " AND dt>?"; pp=(item,base_dt)
    for sid,dt,qty,rate,pqv,cu,row_uom,ptype in conn.execute(oq+" ORDER BY dt,id",op):
        base,unit_rate=_lot_base_and_rate(qty,rate,pqv,cu,row_uom,ptype,baseu)
        lots.append({'type':'opening','id':sid,'dt':dt,'base':base,'left':base,'rate':unit_rate,'pack_qty':float(pqv or 1)})
    for sid,dt,qty,rate,pqv,cu,row_uom,ptype in conn.execute(pq+" ORDER BY dt,id",pp):
        base,unit_rate=_lot_base_and_rate(qty,rate,pqv,cu,row_uom,ptype,baseu)
        lots.append({'type':'purchase','id':sid,'dt':dt,'base':base,'left':base,'rate':unit_rate,'pack_qty':float(pqv or 1)})
    lots.sort(key=lambda x:(x['dt'],x['type'],x['id'])); return lots

def issue_uom_display(item,iu): return iu or (item_info(item)[2] if item_info(item) else '')
def _rebuild_fifo_core(item=None):
    items=[item] if item else [r[0] for r in conn.execute('SELECT DISTINCT item FROM issues')]
    for it in items:
        lots=fifo_lots(it)
        bm=_baseline_meta(it); cutoff_id=bm[3]
        iq="SELECT id,dt,issue_qty_base,qty,issue_uom,COALESCE(note,''),COALESCE(issue_cost,0) FROM issues WHERE item=?"
        ip=(it,)
        if bm[0] and cutoff_id:
            iq += ' AND (id>? OR COALESCE(issue_cost,0)<=0)'; ip=(it,cutoff_id)
        elif bm[0]:
            iq += ' AND (dt>? OR COALESCE(issue_cost,0)<=0)'; ip=(it,bm[0])
        issues=list(conn.execute(iq+' ORDER BY dt,id',ip))
        if issues:
            marks=','.join('?' for _ in issues)
            conn.execute(f'DELETE FROM issue_allocations WHERE issue_id IN ({marks})',tuple(row[0] for row in issues))
        for iid,dt,base_qty,qty,iu,note,old_cost in issues:
            need=float(base_qty or 0)
            if need<=1e-9 and float(qty or 0)>1e-9:
                try:
                    need=float(qty_to_base(it,float(qty or 0),iu) or 0)
                    if need>1e-9: conn.execute('UPDATE issues SET issue_qty_base=? WHERE id=?',(need,iid))
                except Exception: need=0.0
            if need<=1e-9: continue
            original_need=need; used=[]; consumed=[]
            for lot in _fifo_order(lots,dt):
                if need<=1e-9: break
                take=min(need,float(lot['left']))
                if take>1e-9:
                    conn.execute('INSERT INTO issue_allocations(issue_id,source_type,source_id,qty,rate) VALUES(?,?,?,?,?)',(iid,lot['type'],lot['id'],take,lot['rate']))
                    lot['left']-=take; need-=take; consumed.append((lot,take)); used.append((take,lot['rate']))
            # A legacy baseline can hide the purchase lot linked to a direct issue.
            # Use that linked lot only for the remaining amount, after older visible FIFO lots.
            match=re.search(r'\[Purchase ID (\d+)\]',str(note or ''),re.I)
            if need>1e-9 and match:
                try:
                    pid=int(match.group(1))
                    if not any(l['type']=='purchase' and int(l['id'])==pid for l in lots):
                        pr=conn.execute("SELECT dt,qty,rate,COALESCE(pack_qty,1),COALESCE(NULLIF(pack_capacity_uom,''),uom),COALESCE(NULLIF(uom,''),''),COALESCE(pack_size,'LOOSE') FROM purchases WHERE id=? AND item=?",(pid,it)).fetchone()
                        if pr and str(pr[0])<=str(dt):
                            pdt,pqty,prate,pcap,pcapu,pbase,ptype=pr
                            baseu=(item_info(it)[2] if item_info(it) else pbase)
                            available=pack_to_base_qty(pqty,pcap,pcapu,baseu)
                            take=min(need,available)
                            if take>1e-9:
                                rr=purchase_rate_per_base(pcap,pcapu,baseu,prate,ptype)
                                conn.execute('INSERT INTO issue_allocations(issue_id,source_type,source_id,qty,rate) VALUES(?,?,?,?,?)',(iid,'purchase',pid,take,rr))
                                used.append((take,rr)); need-=take
                except Exception: pass
            if need>1e-9:
                # Roll back this issue's partial allocations, but don't silently roll back
                # the successful FIFO calculations for unrelated items.
                for lot,take in consumed: lot['left']+=take
                conn.execute('DELETE FROM issue_allocations WHERE issue_id=?',(iid,))
                conn.execute("UPDATE issues SET price_breakup='FIFO COST NEEDS REVIEW',issue_cost=0,avg_rate=0 WHERE id=?",(iid,))
                continue
            cost=sum(q*r for q,r in used); avg=cost/original_need if original_need else 0
            baseu=str(item_info(it)[2] if item_info(it) else 'unit')
            breakup=' + '.join(f'{q:g} {baseu} base @ ₹{r:g}/{baseu}' for q,r in used)
            conn.execute('UPDATE issues SET price_breakup=?,issue_cost=?,avg_rate=? WHERE id=?',(breakup,cost,avg,iid))

def rebuild_fifo(item=None):
    """Same FIFO algorithm as before, but in server mode it runs on an in-memory copy and only the CHANGED rows are written."""
    if not REMOTE_MODE or _FastRead.busy: return _rebuild_fifo_core(item)
    def snap(m):
        al={}
        for iid,st,sid,q,r in m.execute('SELECT issue_id,source_type,source_id,qty,rate FROM issue_allocations ORDER BY issue_id,id').fetchall(): al.setdefault(iid,[]).append((st,sid,q,r))
        iss={r[0]:(r[1],r[2],r[3],r[4]) for r in m.execute('SELECT id,price_breakup,issue_cost,avg_rate,issue_qty_base FROM issues').fetchall()}
        return al,iss
    key_a=lambda L:[(a,b,round(float(c or 0),9),round(float(d or 0),9)) for a,b,c,d in (L or [])]
    key_i=lambda v:(v[0],round(float(v[1] or 0),6),round(float(v[2] or 0),9),round(float(v[3] or 0),9))
    with _FastRead(reuse=False) as fr:
        if not fr._active: return _rebuild_fifo_core(item)
        a0,i0=snap(conn); _rebuild_fifo_core(item); a1,i1=snap(conn)
    for iid in set(a0)|set(a1):
        if key_a(a0.get(iid))!=key_a(a1.get(iid)):
            conn.execute('DELETE FROM issue_allocations WHERE issue_id=?',(iid,))
            for st,sid,q,r in a1.get(iid,[]): conn.execute('INSERT INTO issue_allocations(issue_id,source_type,source_id,qty,rate) VALUES(?,?,?,?,?)',(iid,st,sid,q,r))
    for iid,v in i1.items():
        if iid not in i0 or key_i(i0[iid])!=key_i(v):
            conn.execute('UPDATE issues SET price_breakup=?,issue_cost=?,avg_rate=?,issue_qty_base=? WHERE id=?',(v[0],v[1],v[2],v[3],iid))


try: _ensure_fifo_fresh()
except Exception: conn.rollback()


def fifo_preview(item, base_qty, dt):
    """Preview FIFO cost for an unsaved issue line without changing the database.
    Stock dated up to the issue date is used first; if it is not enough, later-dated stock is used."""
    try:
        need=float(base_qty or 0)
    except Exception:
        need=0.0
    if need <= 1e-9 or not item:
        return 0.0, 0.0, ''
    lots=fifo_lots(item)
    saved=list(conn.execute(
        "SELECT id,dt,issue_qty_base,qty,issue_uom FROM issues "
        "WHERE item=? AND dt<=? ORDER BY dt,id",(item,dt)))
    for iid,idt,ib,iq,iu in saved:
        rem=float(ib or 0)
        if rem<=1e-9: continue
        for lot in _fifo_order(lots,idt):
            if rem<=1e-9: break
            take=min(rem,lot['left'])
            if take>1e-9:
                lot['left']-=take
                rem-=take
    pending=0.0
    for line in issue_cart:
        if str(line[0]).strip()!=str(item).strip():
            continue
        lbase=float(line[7] or 0)
        pending+=lbase
        rem=lbase
        for lot in _fifo_order(lots,dt):
            if rem<=1e-9: break
            take=min(rem,lot['left'])
            if take>1e-9:
                lot['left']-=take
                rem-=take
    rem=need
    used=[]; used_later=False
    for lot in _fifo_order(lots,dt):
        if rem<=1e-9: break
        take=min(rem,lot['left'])
        if take>1e-9:
            used.append((take,lot['rate']))
            if str(lot['dt'])[:10]>str(dt)[:10]: used_later=True
            rem-=take
    if rem>1e-9:
        return 0.0, 0.0, f"Insufficient stock by {rem:g} base units"
    if used_later:
        # Using later-dated stock: make sure the item's real total stock (all dates) really covers it.
        try:
            if need+pending>stock_numbers(item)[4]+1e-6:
                return 0.0, 0.0, "Insufficient stock (later-dated issues already use the remaining stock)"
        except Exception:
            pass
    cost=sum(q*r for q,r in used)
    avg=cost/need if need else 0.0
    baseu=(item_info(item)[2] if item_info(item) else '') or 'unit'
    breakup=' + '.join(f'{q:g} {baseu} @ ₹{r:g}/{baseu}' for q,r in used)
    if used_later: breakup+=' (uses stock dated after the issue date)'
    return cost,avg,breakup

def issue_closing_preview(item, base_qty, dt):
    """READ-ONLY: (closing_qty_base, closing_value) after the saved stock, the pending batch lines for this
    item and this new issue are all taken out (oldest lot first). Does not alter FIFO or any saved data."""
    lots=_stock_lots_after_saved(item)
    pending=[float(l[7] or 0) for l in issue_cart if str(l[0]).strip()==str(item).strip()]
    for need in pending+[float(base_qty or 0)]:
        _consume_fifo(lots,need,dt if parse_date(dt) else None)
    closing_qty=stock_numbers(item)[4]-sum(pending)-float(base_qty or 0)
    return closing_qty,_lots_value(lots)

def issue_stock_text(item, qty_base):
    info=item_info(item)
    baseu=((info[2] if info else '') or 'unit'); pack=str(info[0] if info else '').upper(); cap=float(info[1] or 1) if info else 1.0
    txt='{:,.2f} {}'.format(qty_base,baseu)
    if pack and pack!='LOOSE' and cap>0:
        try:
            r=conn.execute("SELECT COALESCE(pack_capacity_uom,'') FROM items WHERE name=?",(item,)).fetchone()
            cap_uom=(r[0] if r and r[0] else baseu)
            per_pack=cap*uom_multiplier(cap_uom,baseu)
            if per_pack>0: txt+=' ({:,.2f} {})'.format(qty_base/per_pack,pack)
        except Exception: pass
    return txt

def update_issue_fifo_preview(*_):
    """Show the FIFO rate and amount before the issue is saved."""
    update_issue_stock_label()
    try:
        item=issue_es['item'].get().strip()
        qty=float(issue_es['qty'].get().strip() or 0)
        iu=issue_es['issue_uom'].get().strip()
        dt=issue_es['dt'].get().strip()
        base=issue_base_qty(item,qty,iu) if item and qty>0 and iu else 0
        if base<=0 or not parse_date(dt):
            if item and item_info(item):
                issue_fifo_preview_lbl.config(text=f'Available Stock: {issue_stock_text(item,stock_numbers(item)[4])} | Stock Value: ₹{current_stock_value(item):,.2f} | Enter Issue Qty to see Issue Amount and Closing')
            else:
                issue_fifo_preview_lbl.config(text='FIFO Rate: ₹0.00 | Issue Amount: ₹0.00')
            return
        cost,avg,breakup=fifo_preview(item,base,dt)
        if breakup.startswith('Insufficient'):
            issue_fifo_preview_lbl.config(text=f'FIFO Rate: — | Issue Amount: — | {breakup}')
        else:
            baseu=(item_info(item)[2] if item_info(item) else '') or 'unit'
            _cq,_cv=issue_closing_preview(item,base,dt)
            issue_fifo_preview_lbl.config(text=f'FIFO Rate: ₹{avg:,.2f}/{baseu} | Issue Amount: ₹{cost:,.2f} | Closing Qty: {issue_stock_text(item,_cq)} | Closing Value: ₹{_cv:,.2f}')
    except Exception:
        issue_fifo_preview_lbl.config(text='FIFO Rate: ₹0.00 | Issue Amount: ₹0.00')

def update_issue_stock_label(*_):
    """READ-ONLY: big stock line right under the item box so the operator sees how much can be issued."""
    try:
        item=issue_es['item'].get().strip(); info=item_info(item) if item else None
        if not info:
            issue_stock_lbl.config(text='OPENING STOCK: select an item to see available stock',foreground='#6d28d9'); return
        cur=stock_numbers(item)[4]
        pending=sum(float(l[7] or 0) for l in issue_cart if str(l[0]).strip()==item)
        txt=f'OPENING STOCK: {issue_stock_text(item,cur)}'
        if pending>1e-9: txt+=f'   |   Already in this batch: {issue_stock_text(item,pending)}   |   AVAILABLE NOW: {issue_stock_text(item,cur-pending)}'
        txt+=f'   |   Stock Value: ₹{current_stock_value(item):,.2f}'
        _idt=issue_es['dt'].get().strip()
        if _idt and _idt!=today(): txt+=f'   |   ⚠ ISSUE DATE {_idt} is not today ({today()})'
        issue_stock_lbl.config(text=txt,foreground=('#b91c1c' if cur-pending<=1e-9 else '#047857'))
    except Exception:
        issue_stock_lbl.config(text='OPENING STOCK: not available')

def add_issue_line():
    _hide_item_list()
    item=issue_es['item'].get().strip(); brand=issue_es['brand'].get().strip(); iu=issue_es['issue_uom'].get().strip().upper(); note=issue_es['note'].get().strip()
    try: qty=float(issue_es['qty'].get().strip() or 0)
    except: return messagebox.showerror('Stock Issue','Issue Qty must be numeric.')
    uom=issue_es['uom'].get().strip().upper()
    if not item:return messagebox.showerror('Stock Issue','Please select/type an Item.')
    if not iu:return messagebox.showerror('Stock Issue','Issue Unit is required.')
    if qty<=0:return messagebox.showerror('Stock Issue','Issue Qty must be greater than 0.')
    try: base=issue_base_qty(item,qty,iu)
    except ValueError as ex:return messagebox.showerror('Stock Issue',str(ex))
    info=item_info(item)
    purchase_unit=str(info[0] or '').upper() if info else ''
    cap=float(info[1] or 1) if info else 1.0
    base_uom=str(info[2] or '').upper() if info else uom
    stored_cap=cap if purchase_unit and iu==purchase_unit and purchase_unit!='LOOSE' else 1.0
    stored_pack=purchase_unit if purchase_unit and iu==purchase_unit and purchase_unit!='LOOSE' else 'LOOSE'
    stored_cap_uom=(conn.execute("SELECT COALESCE(pack_capacity_uom,'') FROM items WHERE name=?",(item,)).fetchone()[0] or base_uom).upper() if stored_pack!='LOOSE' else base_uom
    dt=issue_es['dt'].get().strip()
    cost,avg,breakup=fifo_preview(item,base,dt)
    if breakup.startswith('Insufficient'):
        return messagebox.showerror('Stock Issue',breakup)
    if base<=0 or cost<0:
        return messagebox.showerror('Stock Issue','FIFO cost could not be calculated for this issue.')
    try: _cq,_cv=issue_closing_preview(item,base,dt); _cq_txt=issue_stock_text(item,_cq); _cv_txt=f'₹{_cv:,.2f}'
    except Exception: _cq_txt=''; _cv_txt=''
    try: _op_txt=issue_stock_text(item,stock_numbers(item)[4]-sum(float(l[7] or 0) for l in issue_cart if str(l[0]).strip()==str(item).strip()))
    except Exception: _op_txt=''
    line=(item,brand,qty,iu,stored_cap,base_uom,note,base,stored_pack,stored_cap_uom); issue_cart.append(line)
    issue_cart_tv.insert('', 'end', values=(item,brand,_op_txt,qty,iu,base_uom,f'₹{avg:,.2f}',f'₹{cost:,.2f}',_cq_txt,_cv_txt,note))
    issue_total_lbl.config(text=f'Batch Items: {len(issue_cart)} | Last FIFO Rate: ₹{avg:,.2f}/{base_uom or "base"} | Last Amount: ₹{cost:,.2f}')
    issue_fifo_preview_lbl.config(text=f'FIFO Rate: ₹{avg:,.2f}/{base_uom or "base"} | Issue Amount: ₹{cost:,.2f}' + ((' | Closing Qty: '+_cq_txt+' | Closing Value: '+_cv_txt) if _cq_txt else '') + (f' | {breakup}' if breakup else ''))
    issue_es['qty'].delete(0,'end'); issue_es['note'].delete(0,'end'); update_issue_stock_label()

def remove_issue_line():
    s=issue_cart_tv.selection()
    if not s:return
    idx=issue_cart_tv.index(s[0]); issue_cart_tv.delete(s[0]); issue_cart.pop(idx); issue_total_lbl.config(text=f'Batch Items: {len(issue_cart)}'); update_issue_stock_label()

def save_issue_batch():
    _hide_item_list()
    dt=norm_date(issue_es['dt'].get().strip()); dep=issue_es['department'].get().strip()
    if not parse_date(dt):return messagebox.showerror('Stock Issue','Issue Date must be YYYY-MM-DD.')
    if not dep:return messagebox.showerror('Stock Issue','Department is required.')
    if not issue_cart:return messagebox.showerror('Stock Issue','Add at least one item to the dispatch.')
    _veh=disp_es['vehicle_no'].get().strip().upper(); _tm=disp_es['dispatch_time'].get().strip()
    if not _veh: return messagebox.showerror('Dispatch','Vehicle No is required (type HAND DELIVERY if there is no vehicle).')
    if not re.match(r'^([01]?\d|2[0-3]):[0-5]\d$',_tm): return messagebox.showerror('Dispatch','Dispatch Time must be HH:MM (24 hour), example 14:30.')
    _tm='%02d:%s'%(int(_tm.split(':')[0]),_tm.split(':')[1])
    # V5: double-entry guard (same date + department + item + quantity already saved, or repeated inside this batch)
    assign_missing_issue_no()
    _dups=[]; _seen={}
    for _it,_br,_q,_iu,_cap,_uom,_nt,_base,_sp,_scu in issue_cart:
        _k=(str(_it).strip().lower(),round(float(_base or 0),6))
        _seen[_k]=_seen.get(_k,0)+1
        if _seen[_k]==2: _dups.append(f'{_it}  {_q:g} {_iu}  - entered twice in this batch')
        _r=conn.execute("SELECT COALESCE(issue_no,''),id FROM issues WHERE substr(dt,1,10)=? AND LOWER(TRIM(department))=LOWER(TRIM(?)) AND LOWER(TRIM(item))=LOWER(TRIM(?)) AND ABS(COALESCE(issue_qty_base,0)-?)<0.000001 ORDER BY id LIMIT 1",(str(dt)[:10],dep,_it,float(_base or 0))).fetchone()
        if _r: _dups.append(f'{_it}  {_q:g} {_iu}  - already saved as {_r[0] or "ID "+str(_r[1])}')
    if _dups and not messagebox.askyesno('Possible DOUBLE ENTRY','These look like double entries ('+dt+', '+dep+'):\n\n'+'\n'.join(_dups[:12])+'\n\nSave anyway?',default='no'):
        return
    issue_no=f'DSP-{next_issue_number():04d}'
    try:
        for item,brand,qty,iu,cap,uom,note,base,stored_pack,stored_cap_uom in issue_cart:
            conn.execute('INSERT INTO issues(dt,department,item,brand,qty,unit,pack_size,pack_qty,uom,issue_uom,issue_qty_base,note,issue_no) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',(dt,dep,item,brand,qty,iu,stored_pack,cap,uom,iu,base,note,issue_no))
        conn.execute("INSERT INTO dispatches(dispatch_no,dt,dispatch_time,store,vehicle_no,driver,driver_phone,remarks,status,created_by) VALUES(?,?,?,?,?,?,?,?,'DISPATCHED',?)",(issue_no,dt,_tm,dep,_veh,disp_es['driver'].get().strip(),disp_es['driver_phone'].get().strip(),disp_es['remarks'].get().strip(),SESSION.get('user','')))
        rebuild_fifo(); conn.commit(); rebuild_department_stock_lots(); issue_cart.clear(); issue_cart_tv.delete(*issue_cart_tv.get_children()); issue_total_lbl.config(text='Batch Items: 0'); issue_es['dt'].delete(0,'end'); issue_es['dt'].insert(0,today()); update_issue_fifo_preview(); refresh_issues(); stock(); show_report(); disp_es['remarks'].delete(0,'end'); disp_es['dispatch_time'].delete(0,'end'); disp_es['dispatch_time'].insert(0,_now_hm()); _refresh_dispatch_lists()
        if messagebox.askyesno('Dispatch Saved',f'Dispatch {issue_no} saved.\n\nTo: {dep}\nVehicle: {_veh}   Time: {_tm}\n\nPrint the challan now?'): print_challan(issue_no)
    except Exception as ex: conn.rollback(); messagebox.showerror('Stock Issue Error',str(ex))

def clear_issue():
    _hide_item_list(); issue_selected[0]=None; issue_cart.clear(); issue_cart_tv.delete(*issue_cart_tv.get_children()); issue_total_lbl.config(text='Batch Items: 0'); issue_es['dt'].delete(0,'end'); issue_es['dt'].insert(0,today()); issue_es['item'].delete(0,'end'); issue_es['brand'].delete(0,'end'); issue_es['qty'].delete(0,'end'); issue_es['issue_uom'].set(''); issue_es['uom'].set(''); issue_es['note'].delete(0,'end'); issue_refresh_dropdowns(); update_issue_fifo_preview()
# V5: ISSUE CHECK / SEARCH - find a stock-out by Issue No, Department, Item or Date and see whether the entry exists
issue_search_filter=['']
issue_search_var=tk.StringVar()
isf=ttk.LabelFrame(f,text='DISPATCH SEARCH  (type Dispatch No, Store, Vehicle, Driver, Item name or Date)',padding=6); isf.pack(fill='x',padx=8,pady=(6,0))
issue_search_e=ttk.Entry(isf,textvariable=issue_search_var,width=30); issue_search_e.pack(side='left',padx=4)
issue_status_lbl=tk.Label(isf,text='',font=('Segoe UI',10,'bold'),anchor='w',justify='left')
def issue_search(event=None):
    t=issue_search_var.get().strip(); issue_search_filter[0]=t
    try: refresh_issues()
    except Exception as ex: print('Issue search refresh:',ex)
    if not t:
        issue_status_lbl.config(text='',fg='black'); return
    like=f'%{t}%'
    rows=conn.execute("SELECT COALESCE(issue_no,''),substr(dt,1,10),department,COUNT(*) FROM issues WHERE COALESCE(issue_no,'') LIKE ? OR department LIKE ? OR item LIKE ? OR substr(dt,1,10) LIKE ? GROUP BY 1,2,3 ORDER BY 2 DESC,1 DESC LIMIT 8",(like,like,like,like)).fetchall()
    if rows:
        lines=[f'\u2714 ISSUE ENTRY FOUND  ({len(rows)} slip(s) shown)']
        for no,d,dep,n in rows: lines.append(f'   {no or "NO ISSUE NO"}  |  {d}  |  {dep}  |  {n} line(s)')
        issue_status_lbl.config(text='\n'.join(lines),fg='#15803d')
    else:
        issue_status_lbl.config(text=f'\u2718 NO ISSUE ENTRY FOUND for "{t}"  -  stock out is not saved / Issue No not generated.',fg='#b91c1c')
def issue_search_clear():
    issue_search_var.set(''); issue_search()
ttk.Button(isf,text='SEARCH',command=issue_search,style='Save.TButton').pack(side='left',padx=4)
ttk.Button(isf,text='SHOW ALL',command=issue_search_clear).pack(side='left',padx=4)
issue_status_lbl.pack(side='left',padx=12,fill='x',expand=True)
issue_search_e.bind('<Return>',issue_search)
issue_tv=ttk.Treeview(f,columns=('id','date','issue_no','department','item','brand','opening','qty','issue_uom','uom','closing','price','avg','cost','note','vehicle','dtime','dstatus'),show='headings',height=9)
for k,l,w in [('id','ID',45),('date','Date',90),('issue_no','Issue No',85),('department','Dispatched To',120),('item','Item',130),('brand','Brand',100),('opening','Opening Qty',105),('qty','Issue Qty',75),('issue_uom','Issue Unit',80),('uom','Stock UOM',75),('closing','Closing Qty',105),('price','FIFO Price',170),('avg','Avg Rate',80),('cost','Total Amount',95),('note','Note',120),('vehicle','Vehicle',100),('dtime','Time',60),('dstatus','Status',95)]:issue_tv.heading(k,text=l);issue_tv.column(k,width=w)
issue_tv.pack(fill='both',expand=True,padx=8)
@_fast_read
def _issue_open_close_map():
    """READ-ONLY. For every saved issue: stock of that item just before / just after it (stock UOM),
    walking Opening Stock + Purchases - earlier Issues - Wastage by date. Nothing is written."""
    res={}
    for (it,) in conn.execute('SELECT DISTINCT item FROM issues').fetchall():
        try:
            info=item_info(it); baseu=((info[2] if info else '') or '')
            lots=[(norm_date(l['dt']),float(l['base'] or 0)) for l in fifo_lots(it)]
            bd,oc,pc,ic,wc=_baseline_meta(it)
            iq="SELECT id,dt,COALESCE(issue_qty_base,0),qty,issue_uom FROM issues WHERE item=?"; ip=(it,)
            wq="SELECT dt,qty,unit FROM wastage WHERE item=?"; wp=(it,)
            if bd and ic: iq+=" AND id>?"; ip=(it,ic); wq+=" AND id>?"; wp=(it,wc)
            elif bd: iq+=" AND dt>?"; ip=(it,bd); wq+=" AND dt>?"; wp=(it,bd)
            wast=[(norm_date(d),qty_to_base(it,float(q or 0),u)) for d,q,u in conn.execute(wq,wp)]
            rows=[(iid,norm_date(dt),float(b or 0),q,u) for iid,dt,b,q,u in conn.execute(iq,ip)]
            rows.sort(key=lambda r:(r[1],r[0]))
            prior=0.0
            for iid,dt,b,q,u in rows:
                if b<=1e-9 and q:
                    try: b=float(qty_to_base(it,float(q or 0),u) or 0)
                    except Exception: b=0.0
                added=sum(x for d,x in lots if d<=dt); wa=sum(x for d,x in wast if d<=dt)
                op=added-prior-wa
                res[iid]=(op,op-b,baseu); prior+=b
        except Exception: continue
    return res
def next_issue_number():
    mx=0
    for (g,) in conn.execute("SELECT DISTINCT issue_no FROM issues WHERE issue_no LIKE 'DSP-%'").fetchall():
        try: mx=max(mx,int(str(g)[4:]))
        except Exception: pass
    return mx+1
def assign_missing_issue_no():
    """One Issue No per (date + department) for old/direct-transfer rows that have none. Only fills EMPTY issue_no values."""
    try:
        if not conn.execute("SELECT 1 FROM issues WHERE COALESCE(issue_no,'')='' LIMIT 1").fetchone(): return
        groups=conn.execute("SELECT substr(dt,1,10),LOWER(TRIM(department)),MIN(id) FROM issues WHERE COALESCE(issue_no,'')='' GROUP BY 1,2 ORDER BY 3").fetchall()
        n=next_issue_number()
        for d,dep,_ in groups:
            conn.execute("UPDATE issues SET issue_no=? WHERE substr(dt,1,10)=? AND LOWER(TRIM(department))=? AND COALESCE(issue_no,'')=''",(f'DSP-{n:04d}',d,dep)); n+=1
        conn.commit()
    except Exception: conn.rollback()
def refresh_issues():
    assign_missing_issue_no()
    _t=issue_search_filter[0].strip(); _w=''; _a=()
    if _t: _w=" WHERE COALESCE(issue_no,'') LIKE ? OR department LIKE ? OR item LIKE ? OR substr(dt,1,10) LIKE ? OR COALESCE(issue_no,'') IN (SELECT dispatch_no FROM dispatches WHERE vehicle_no LIKE ? OR driver LIKE ?)"; _a=(f'%{_t}%',)*6
    issue_tv.delete(*issue_tv.get_children()); rows=list(conn.execute("SELECT id,substr(dt,1,10),department,item,COALESCE(brand,''),qty,issue_uom,COALESCE(NULLIF(uom,''),unit),price_breakup,avg_rate,issue_cost,note,COALESCE(issue_no,''),COALESCE((SELECT vehicle_no FROM dispatches d WHERE d.dispatch_no=issues.issue_no),''),COALESCE((SELECT dispatch_time FROM dispatches d WHERE d.dispatch_no=issues.issue_no),''),COALESCE((SELECT status FROM dispatches d WHERE d.dispatch_no=issues.issue_no),'') FROM issues"+_w+" ORDER BY dt DESC,id DESC",_a))
    oc=_issue_open_close_map()
    for r in rows:
        o=oc.get(r[0]); u=(o[2] if o else '')
        opt=f'{o[0]:,.2f} {u}'.strip() if o else ''; clt=f'{o[1]:,.2f} {u}'.strip() if o else ''
        issue_tv.insert('','end',values=(r[0],norm_date(r[1]),r[12],r[2],r[3],r[4],opt,r[5],r[6],r[7],clt,r[8],r[9],r[10],r[11],r[13],r[14],r[15]),tags=(('received',) if r[15]=='RECEIVED' else ()))
@_needs_admin('Delete a Stock Out (issue) entry')
def delete_issue():
    s=issue_tv.selection()
    if s and messagebox.askyesno('Delete','Delete selected issue line?'):
        iid=int(issue_tv.item(s[0],'values')[0]);
        used=conn.execute('SELECT COALESCE(SUM(sa.qty_base),0) FROM sales_allocations sa JOIN department_stock_lots dl ON dl.id=sa.lot_id WHERE dl.issue_id=?',(iid,)).fetchone()[0]
        if float(used or 0)>1e-9: return messagebox.showwarning('Cannot Delete Issue','This department issue stock has already been consumed by a sale. Delete the related sale first.')
        conn.execute('DELETE FROM issues WHERE id=?',(iid,));rebuild_fifo();conn.commit();rebuild_department_stock_lots();refresh_issues();stock();show_report();dashboard()
@_needs_admin('Edit a saved Stock Out (issue) entry')
def edit_saved_issue(_=None):
    sel=issue_tv.selection()
    if not sel:
        messagebox.showwarning('Edit Issue','Select a saved issue row in the bottom table first.',parent=root); return
    iid=int(issue_tv.item(sel[0],'values')[0])
    row=conn.execute("SELECT id,dt,department,item,COALESCE(brand,''),qty,COALESCE(issue_uom,unit),COALESCE(note,''),COALESCE(issue_qty_base,0) FROM issues WHERE id=?",(iid,)).fetchone()
    if not row:
        messagebox.showerror('Edit Issue','Selected issue no longer exists.',parent=root); return
    _i,odt,odep,oitem,obrand,oqty,oiu,onote,obase=row
    odt=norm_date(odt); oiu=str(oiu or '').upper()
    import re as _re
    m=_re.search(r'\[Purchase ID (\d+)\]',onote); linked_pid=int(m.group(1)) if m else None
    direct=onote.startswith('Direct Transfer from Purchase Invoice')
    used=float(conn.execute('SELECT COALESCE(SUM(sa.qty_base),0) FROM sales_allocations sa JOIN department_stock_lots dl ON dl.id=sa.lot_id WHERE dl.issue_id=?',(iid,)).fetchone()[0] or 0)>1e-9
    win=tk.Toplevel(root); win.title(f'Edit Stock Issue (ID {iid})'); win.transient(root); win.grab_set()
    W={}
    def add(r,key,label,val,values=None,state=None):
        ttk.Label(win,text=label).grid(row=r,column=0,padx=8,pady=4,sticky='w')
        if values is not None:
            w=ttk.Combobox(win,width=33,values=values,state=state or 'normal'); w.set(val)
        else:
            w=ttk.Entry(win,width=36); w.insert(0,str(val))
        w.grid(row=r,column=1,padx=8,pady=4,sticky='ew'); W[key]=w
    add(0,'dt','Issue Date (YYYY-MM-DD)',odt)
    add(1,'department','Department',odep,[r[0] for r in conn.execute('SELECT name FROM departments ORDER BY name')],'readonly')
    add(2,'item','Item',oitem,[r[0] for r in conn.execute('SELECT name FROM items ORDER BY name')])
    add(3,'brand','Brand',obrand)
    add(4,'qty','Issue Qty',f'{float(oqty or 0):g}')
    def _units(item):
        info=item_info(item); vals=list(uoms)
        if info and info[0] and str(info[0]).upper() not in vals and str(info[0]).upper()!='LOOSE': vals.insert(0,str(info[0]).upper())
        return vals
    add(5,'issue_uom','Issue Unit',oiu,_units(oitem),'readonly')
    add(6,'note','Note',onote)
    W['item'].bind('<<ComboboxSelected>>',lambda e:W['issue_uom'].configure(values=_units(W['item'].get().strip())))
    msg=''
    if direct: msg='Direct Transfer from Purchase: Date, Item, Unit and Note are locked (change them in Purchase Entry). Qty / Department / Brand can be edited.'
    if used: msg=(msg+'\n' if msg else '')+'This department stock is already used in Sales: only Brand and Note can be changed.'
    if msg: ttk.Label(win,text=msg,foreground='#b45309',wraplength=430,justify='left').grid(row=7,column=0,columnspan=2,padx=8,pady=4,sticky='w')
    lock=set()
    if direct: lock|={'dt','item','issue_uom','note'}
    if used: lock|={'dt','department','item','qty','issue_uom'}
    for k in lock:
        try: W[k].config(state='disabled')
        except Exception: pass
    def save_changes():
        try:
            ndt=norm_date(W['dt'].get().strip()); ndep=W['department'].get().strip(); nitem=W['item'].get().strip()
            nbrand=W['brand'].get().strip(); nqty=float(W['qty'].get()); niu=W['issue_uom'].get().strip().upper(); nnote=W['note'].get().strip()
            if not parse_date(ndt) or not ndep or not nitem or not niu or nqty<=0: raise ValueError
        except Exception:
            messagebox.showwarning('Edit Issue','Enter valid Date, Department, Item, Qty (>0) and Issue Unit.',parent=win); return
        info=item_info(nitem)
        if not info:
            messagebox.showwarning('Edit Issue','Item must exist in Item Master.',parent=win); return
        try: nbase=issue_base_qty(nitem,nqty,niu)
        except ValueError as ex:
            messagebox.showerror('Edit Issue',str(ex),parent=win); return
        avail=stock_numbers(nitem)[4]+(float(obase or 0) if nitem==oitem else 0.0)
        if nbase>avail+1e-9:
            messagebox.showerror('Edit Issue',f'Insufficient stock. Available for this issue: {issue_stock_text(nitem,avail)}',parent=win); return
        if linked_pid:
            pr=conn.execute('SELECT qty FROM purchases WHERE id=?',(linked_pid,)).fetchone()
            if pr:
                others=sum(float(x[0] or 0) for x in conn.execute("SELECT qty FROM issues WHERE note LIKE ? AND id<>?",(f'%[Purchase ID {linked_pid}]',iid)))
                if nqty+others>float(pr[0] or 0)+1e-8:
                    messagebox.showerror('Edit Issue',f'Total direct issue ({nqty+others:g}) cannot exceed the purchase quantity ({float(pr[0]):g}).',parent=win); return
        purchase_unit=str(info[0] or '').upper(); cap=float(info[1] or 1); base_uom=str(info[2] or '').upper()
        pack_ok=bool(purchase_unit and niu==purchase_unit and purchase_unit!='LOOSE')
        stored_cap=cap if pack_ok else 1.0; stored_pack=purchase_unit if pack_ok else 'LOOSE'
        try:
            conn.execute('BEGIN')
            conn.execute('UPDATE issues SET dt=?,department=?,item=?,brand=?,qty=?,unit=?,pack_size=?,pack_qty=?,uom=?,issue_uom=?,issue_qty_base=?,note=? WHERE id=?',(ndt,ndep,nitem,nbrand,nqty,niu,stored_pack,stored_cap,base_uom,niu,nbase,nnote,iid))
            conn.execute('DELETE FROM department_stock_lots WHERE issue_id=?',(iid,)) if not used else None
            rebuild_fifo(); conn.commit(); rebuild_department_stock_lots()
        except Exception as exc:
            conn.rollback(); messagebox.showerror('Edit Issue Error',str(exc),parent=win); return
        try: refresh_issues(); stock(); show_report(); dashboard()
        except Exception as exc: print('Refresh after issue edit:',exc)
        win.destroy(); messagebox.showinfo('Issue Updated','Issue updated. FIFO cost, stock and dashboard are refreshed.',parent=root)
    bar=ttk.Frame(win); bar.grid(row=8,column=0,columnspan=2,pady=12)
    ttk.Button(bar,text='SAVE CHANGES',command=save_changes,style='Save.TButton').pack(side='left',padx=6)
    ttk.Button(bar,text='CANCEL',command=win.destroy).pack(side='left',padx=6)
    win.columnconfigure(1,weight=1)
issue_tv.bind('<Double-1>',edit_saved_issue)
issue_stock_lbl=ttk.Label(rowf,text='OPENING STOCK: select an item to see available stock',font=('Segoe UI',12,'bold'),foreground='#6d28d9'); issue_stock_lbl.grid(row=2,column=0,columnspan=12,padx=4,pady=(6,2),sticky='w')
ttk.Button(rowf,text='ADD ITEM TO ISSUE',command=add_issue_line).grid(row=1,column=0,columnspan=2,padx=5,pady=5)
ttk.Button(rowf,text='REMOVE SELECTED LINE',command=remove_issue_line).grid(row=1,column=2,columnspan=2,padx=5,pady=5)
bb=ttk.Frame(f);bb.pack(pady=5);ttk.Button(bb,text='SAVE DISPATCH (all items)',command=save_issue_batch,style='Save.TButton').pack(side='left',padx=5);ttk.Button(bb,text='CLEAR BATCH',command=clear_issue,style='Color.TButton').pack(side='left',padx=5);ttk.Button(bb,text='EDIT SELECTED SAVED LINE',command=edit_saved_issue,style='Edit.TButton').pack(side='left',padx=5);ttk.Button(bb,text='DELETE SELECTED SAVED LINE',command=delete_issue,style='Delete.TButton').pack(side='left',padx=5)
# ---------- Dispatch challan / received / edit details ----------
def _dispatch_no_selected():
    s=issue_tv.selection()
    if not s:
        messagebox.showwarning('Dispatch','Select a saved dispatch row in the table first.'); return ''
    dn=str(issue_tv.item(s[0],'values')[2]).strip()
    if not dn:
        messagebox.showwarning('Dispatch','This row has no dispatch number.'); return ''
    return dn

def _ensure_dispatch_header(dn):
    if conn.execute('SELECT 1 FROM dispatches WHERE dispatch_no=?',(dn,)).fetchone(): return
    r=conn.execute("SELECT substr(dt,1,10),department FROM issues WHERE issue_no=? ORDER BY id LIMIT 1",(dn,)).fetchone()
    conn.execute("INSERT INTO dispatches(dispatch_no,dt,store,status) VALUES(?,?,?,'DISPATCHED')",(dn,r[0] if r else today(),r[1] if r else '')); conn.commit()

def _challan_html(dn,show_amounts=True,autoprint=True):
    import html as _h
    _ensure_dispatch_header(dn)
    h=conn.execute("SELECT dispatch_no,dt,dispatch_time,store,vehicle_no,driver,driver_phone,remarks,status,received_at,received_by,received_note FROM dispatches WHERE dispatch_no=?",(dn,)).fetchone()
    lines=conn.execute("SELECT item,COALESCE(brand,''),qty,COALESCE(NULLIF(issue_uom,''),unit),COALESCE(issue_cost,0),COALESCE(note,'') FROM issues WHERE issue_no=? ORDER BY id",(dn,)).fetchall()
    try: comp=get_restaurant_name()
    except Exception: comp='CENTRAL STORE'
    e=lambda x:_h.escape(str(x if x is not None else ''))
    out=['<!doctype html><html><head><meta charset="utf-8"><title>Challan '+e(dn)+'</title><style>',
         '@page{size:A4;margin:12mm}body{font-family:Segoe UI,Arial,sans-serif;font-size:12px;color:#111}h1{margin:0;font-size:20px}',
         '.top{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #111;padding-bottom:6px;margin-bottom:8px}',
         'table{border-collapse:collapse;width:100%}th{background:#e5e7eb;border:1px solid #6b7280;padding:5px;text-align:left}td{border:1px solid #9ca3af;padding:4px 6px}',
         '.info td{border:none;padding:2px 6px}.sig{margin-top:60px;display:flex;justify-content:space-between}.sig div{width:30%;border-top:1px solid #111;padding-top:4px;text-align:center}',
         '.tot td{font-weight:bold;background:#eef2ff}.badge{border:1px solid #111;padding:2px 8px;font-weight:bold}</style></head><body>',
         '<div class="top"><div><h1>'+e(comp)+'</h1><div>DISPATCH CHALLAN / STOCK TRANSFER NOTE</div></div><div style="text-align:right"><div class="badge">'+e(h[0])+'</div><div>Status: '+e(h[8])+'</div></div></div>',
         '<table class="info"><tr><td><b>Dispatch To (Store)</b></td><td>'+e(h[3])+'</td><td><b>Date</b></td><td>'+e(str(h[1])[:10])+'</td></tr>',
         '<tr><td><b>Vehicle No</b></td><td>'+e(h[4])+'</td><td><b>Dispatch Time</b></td><td>'+e(h[2])+'</td></tr>',
         '<tr><td><b>Driver</b></td><td>'+e(h[5])+'  '+e(h[6])+'</td><td><b>Remarks</b></td><td>'+e(h[7])+'</td></tr></table><br>',
         '<table><thead><tr><th>#</th><th>Item</th><th>Brand</th><th style="text-align:right">Qty</th><th>Unit</th>'+('<th style="text-align:right">Amount</th>' if show_amounts else '')+'<th>Note</th></tr></thead><tbody>']
    tot=0.0
    for i,(it,br,q,u,c,n) in enumerate(lines,1):
        tot+=float(c or 0)
        out.append(f'<tr><td>{i}</td><td>{e(it)}</td><td>{e(br)}</td><td style="text-align:right">{float(q or 0):g}</td><td>{e(u)}</td>'+(f'<td style="text-align:right">{float(c or 0):,.2f}</td>' if show_amounts else '')+f'<td>{e(n)}</td></tr>')
    out.append(f'<tr class="tot"><td colspan="3">TOTAL: {len(lines)} item(s)</td><td></td><td></td>'+(f'<td style="text-align:right">{tot:,.2f}</td>' if show_amounts else '')+'<td></td></tr></tbody></table>')
    if h[8]=='RECEIVED': out.append(f'<p><b>RECEIVED</b> by {e(h[10])} on {e(h[9])}. {e(h[11])}</p>')
    out.append('<div class="sig"><div>Dispatched By (Store Keeper)</div><div>Driver Signature</div><div>Received By (Store)</div></div>')
    if autoprint: out.append('<script>window.onload=function(){setTimeout(function(){window.print()},400)}</script>')
    out.append('</body></html>')
    return '\n'.join(out)

def print_challan(dn=None):
    import webbrowser,tempfile
    dn=dn or _dispatch_no_selected()
    if not dn: return
    try:
        amt=messagebox.askyesno('Challan','Show AMOUNTS (value) on the challan?\n\nYes = with amounts     No = quantities only')
        p=os.path.join(tempfile.gettempdir(),'challan_'+dn.replace('/','_')+'.html')
        with open(p,'w',encoding='utf-8') as fh: fh.write(_challan_html(dn,amt))
        webbrowser.open('file:///'+p.replace('\\','/'))
    except Exception as ex: messagebox.showerror('Challan',str(ex))

def _dispatch_dialog(title,fields,on_save,save_text='SAVE'):
    win=tk.Toplevel(root); win.title(title); win.transient(root); win.resizable(False,False)
    ents={}
    for i,(k,l,v) in enumerate(fields):
        tk.Label(win,text=l).grid(row=i,column=0,sticky='e',padx=10,pady=4); e=tk.Entry(win,width=32); e.grid(row=i,column=1,padx=10,pady=4); e.insert(0,v or ''); ents[k]=e
    def go():
        if on_save({k:e.get().strip() for k,e in ents.items()}) is not False: win.destroy()
    bf=tk.Frame(win); bf.grid(row=len(fields),column=0,columnspan=2,pady=10)
    tk.Button(bf,text=save_text,command=go,bg='#059669',fg='white',font=('Segoe UI',10,'bold'),padx=14).pack(side='left',padx=6)
    tk.Button(bf,text='CANCEL',command=win.destroy,padx=14).pack(side='left',padx=6)
    win.grab_set(); list(ents.values())[0].focus_set()

@_needs_admin('Edit dispatch details (vehicle / driver / time)')
def edit_dispatch_details():
    dn=_dispatch_no_selected()
    if not dn: return
    _ensure_dispatch_header(dn)
    h=conn.execute("SELECT vehicle_no,driver,driver_phone,dispatch_time,remarks,substr(dt,1,10) FROM dispatches WHERE dispatch_no=?",(dn,)).fetchone()
    def save(v):
        tm=v['dispatch_time']
        if not re.match(r'^([01]?\d|2[0-3]):[0-5]\d$',tm): messagebox.showerror('Dispatch','Time must be HH:MM (24 hour).'); return False
        if not v['vehicle_no']: messagebox.showerror('Dispatch','Vehicle No is required.'); return False
        conn.execute("UPDATE dispatches SET vehicle_no=?,driver=?,driver_phone=?,dispatch_time=?,remarks=? WHERE dispatch_no=?",(v['vehicle_no'].upper(),v['driver'],v['driver_phone'],'%02d:%s'%(int(tm.split(':')[0]),tm.split(':')[1]),v['remarks'],dn)); conn.commit()
        refresh_issues(); _refresh_dispatch_lists()
    _dispatch_dialog('Edit Dispatch '+dn,[('vehicle_no','Vehicle No',h[0]),('driver','Driver',h[1]),('driver_phone','Driver Phone',h[2]),('dispatch_time','Dispatch Time (HH:MM)',h[3]),('remarks','Remarks',h[4])],save)

def mark_received():
    dn=_dispatch_no_selected()
    if not dn: return
    _ensure_dispatch_header(dn)
    st=conn.execute("SELECT status FROM dispatches WHERE dispatch_no=?",(dn,)).fetchone()[0]
    if st=='RECEIVED' and not messagebox.askyesno('Received','This dispatch is already marked RECEIVED.\nUpdate the received details again?'): return
    def save(v):
        if not v['received_by']: messagebox.showerror('Received','Enter the name of the person who received the goods.'); return False
        if not parse_date(v['date']) or not re.match(r'^([01]?\d|2[0-3]):[0-5]\d$',v['time']): messagebox.showerror('Received','Date must be YYYY-MM-DD and time HH:MM.'); return False
        conn.execute("UPDATE dispatches SET status='RECEIVED',received_at=?,received_by=?,received_note=? WHERE dispatch_no=?",(v['date']+' '+v['time'],v['received_by'],v['note'],dn)); conn.commit(); refresh_issues()
    _dispatch_dialog('Mark Received - '+dn,[('received_by','Received By (name)',''),('date','Received Date',today()),('time','Received Time (HH:MM)',_now_hm()),('note','Note (shortage / damage)','')],save,'MARK RECEIVED')

bb2=ttk.Frame(f); bb2.pack(pady=(0,5))
ttk.Button(bb2,text='PRINT CHALLAN (selected dispatch)',command=print_challan).pack(side='left',padx=5)
ttk.Button(bb2,text='EDIT VEHICLE / TIME',command=edit_dispatch_details).pack(side='left',padx=5)
ttk.Button(bb2,text='MARK RECEIVED',command=mark_received).pack(side='left',padx=5)
issue_tv.tag_configure('received',background='#dcfce7')

def _issue_item_changed(event=None):
    issue_refresh_dropdowns()
    _hide_item_list()
    update_issue_fifo_preview()
issue_es['item'].bind('<<ComboboxSelected>>', _issue_item_changed, add='+')
_issue_preview_after=[None]
def _schedule_issue_fifo_preview(event=None):
    try:
        if _issue_preview_after[0] is not None: root.after_cancel(_issue_preview_after[0])
    except Exception: pass
    _issue_preview_after[0]=root.after(180,update_issue_fifo_preview)
for _k in ('item','qty','issue_uom','dt'):
    issue_es[_k].bind('<KeyRelease>', _schedule_issue_fifo_preview, add='+')
issue_es['issue_uom'].bind('<<ComboboxSelected>>', _schedule_issue_fifo_preview, add='+')
issue_es['department'].bind('<Button-1>', issue_refresh_dropdowns)
issue_cart_tv.delete(*issue_cart_tv.get_children()); issue_total_lbl.config(text='Batch Items: 0')
issue_refresh_dropdowns(); refresh_issues(); update_issue_fifo_preview()


# ---------- Recipe Master / Department Stock / Sales Costing ----------
recipe_cart=[]
recipe_selected=[None]
sales_selected=[None]

def rebuild_department_stock_lots():
    """Rebuild department receipt lots from current Store -> Department issues.
    Existing sales allocations are preserved; issue deletion is blocked when already consumed.
    """
    # Do not rebuild if sales already consume any lot; instead refresh only missing lots.
    # For clean first setup, build all lots from issue allocations.
    if conn.execute("SELECT COUNT(*) FROM sales_allocations").fetchone()[0] > 0:
        # Add missing receipt lots only.
        existing=set(r[0] for r in conn.execute("SELECT issue_id FROM department_stock_lots"))
        for iid,dt,dep,item in conn.execute("SELECT id,dt,department,item FROM issues ORDER BY dt,id"):
            if iid in existing: continue
            for stype,sid,q,rate in conn.execute("SELECT source_type,source_id,qty,rate FROM issue_allocations WHERE issue_id=?",(iid,)):
                conn.execute("INSERT INTO department_stock_lots(issue_id,department,item,dt,qty_base,rate,remaining_base,source_type,source_id) VALUES(?,?,?,?,?,?,?,?,?)",(iid,dep,item,dt,q,rate,q,stype,sid))
        conn.commit(); return
    _iss=conn.execute("SELECT id,dt,department,item,COALESCE(issue_qty_base,0),COALESCE(issue_cost,0) FROM issues ORDER BY dt,id").fetchall()
    _al={}
    for _a,_st,_sid,_q,_r in conn.execute("SELECT issue_id,source_type,source_id,qty,rate FROM issue_allocations ORDER BY issue_id,id").fetchall(): _al.setdefault(_a,[]).append((_st,_sid,_q,_r))
    _exp=[]
    for iid,dt,dep,item,_b,_c in _iss:
        _l=_al.get(iid)
        if _l: _exp+=[(iid,dep,item,dt,round(float(q or 0),9),round(float(r or 0),9),round(float(q or 0),9),stype,sid) for stype,sid,q,r in _l]
        elif float(_b or 0)>0: _exp.append((iid,dep,item,dt,round(float(_b),9),round(float(_c or 0)/float(_b),9),round(float(_b),9),None,None))
    _cur=[(a,b,c,d,round(float(e or 0),9),round(float(f_ or 0),9),round(float(g or 0),9),h,i_) for a,b,c,d,e,f_,g,h,i_ in conn.execute("SELECT issue_id,department,item,dt,qty_base,rate,remaining_base,source_type,source_id FROM department_stock_lots").fetchall()]
    _k=lambda t:(t[0],str(t[7]),str(t[8]),t[4],t[5])
    if sorted(_exp,key=_k)==sorted(_cur,key=_k): return
    conn.execute("DELETE FROM department_stock_lots")
    for iid,dt,dep,item in conn.execute("SELECT id,dt,department,item FROM issues ORDER BY dt,id"):
        allocs=list(conn.execute("SELECT source_type,source_id,qty,rate FROM issue_allocations WHERE issue_id=? ORDER BY id",(iid,)))
        if allocs:
            for stype,sid,q,rate in allocs:
                conn.execute("INSERT INTO department_stock_lots(issue_id,department,item,dt,qty_base,rate,remaining_base,source_type,source_id) VALUES(?,?,?,?,?,?,?,?,?)",(iid,dep,item,dt,q,rate,q,stype,sid))
        else:
            base=float(conn.execute("SELECT COALESCE(issue_qty_base,0) FROM issues WHERE id=?",(iid,)).fetchone()[0] or 0)
            cost=float(conn.execute("SELECT COALESCE(issue_cost,0) FROM issues WHERE id=?",(iid,)).fetchone()[0] or 0)
            rate=cost/base if base else 0
            if base>0:
                conn.execute("INSERT INTO department_stock_lots(issue_id,department,item,dt,qty_base,rate,remaining_base) VALUES(?,?,?,?,?,?,?)",(iid,dep,item,dt,base,rate,base))
    conn.commit()

def department_stock_qty(department,item):
    return float(conn.execute("SELECT COALESCE(SUM(remaining_base),0) FROM department_stock_lots WHERE department=? AND item=?",(department,item)).fetchone()[0] or 0)

def _uom_factor(frm,to):
    """Factor to convert a quantity in unit `frm` into unit `to` (None if not convertible)."""
    a=str(frm or '').strip().upper(); b=str(to or '').strip().upper()
    if a==b: return 1.0
    return {('G','KG'):0.001,('KG','G'):1000.0,('ML','LTR'):0.001,('LTR','ML'):1000.0}.get((a,b))

def _recipe_line_base_need(item,need,iu):
    """Quantity of a raw item expressed in the item's BASE UOM. Returns (need_base, base_uom, error)."""
    info=item_info(item)
    if not info: return 0.0,'',f'Item not found: {item}'
    base=str(info[2] or iu or '').upper()
    f=_uom_factor(iu,base)
    if f is not None: return need*f,base,''
    try:
        return float(issue_base_qty(item,need,iu,info[0] if str(iu).upper()==str(info[0] or '').upper() else '')),base,''
    except Exception:
        return 0.0,base,f'Invalid recipe UOM for {item}: {iu}'

def _explode_recipe(rid,qty,needs,stack=()):
    """Explode a recipe (and its SUB recipes) into raw items. needs = {item: base qty}. Returns error text or ''."""
    if rid in stack: return 'Recipe loop: a sub-recipe is using itself.'
    if len(stack)>8: return 'Sub-recipes are nested too deep.'
    for item,iq,iu,lt in conn.execute("SELECT item,qty,uom,COALESCE(line_type,'ITEM') FROM recipe_lines WHERE recipe_id=? ORDER BY id",(rid,)).fetchall():
        need=float(iq or 0)*float(qty or 0)
        if str(lt).upper()=='RECIPE':
            sub=conn.execute("SELECT id,COALESCE(yield_qty,0),COALESCE(yield_uom,'') FROM recipes WHERE name=?",(item,)).fetchone()
            if not sub: return f'Sub-recipe not found: {item}'
            sid,yq,yu=sub
            if float(yq or 0)<=0 or not yu: return f'Sub-recipe "{item}" needs Yield Qty and Yield UOM.'
            f=_uom_factor(iu,yu)
            if f is None: return f'UOM mismatch for sub-recipe "{item}": {iu} vs its yield {yu}.'
            err=_explode_recipe(sid,need*f/float(yq),needs,stack+(rid,))
            if err: return err
        else:
            nb,base,err=_recipe_line_base_need(item,need,iu)
            if err: return err
            needs[item]=needs.get(item,0.0)+nb
    return ''

def recipe_cost_preview(recipe_name,department,qty_sold):
    rec=conn.execute("SELECT id,selling_price FROM recipes WHERE name=?",(recipe_name,)).fetchone()
    if not rec: return 0,0,[],'Recipe not found.'
    rid,sp=rec; needs={}
    err=_explode_recipe(rid,float(qty_sold or 0),needs)
    if err: return 0,0,[],err
    total=0.0; details=[]
    for item,need_base in needs.items():
        info=item_info(item); base=str(info[2] if info else '').upper()
        lots=list(conn.execute("SELECT id,remaining_base,rate FROM department_stock_lots WHERE department=? AND item=? AND remaining_base>0 ORDER BY dt,id",(department,item)))
        rem=need_base; cost=0.0; alloc=[]
        for lid,left,rate in lots:
            if rem<=1e-9: break
            take=min(rem,float(left or 0))
            if take>1e-9:
                cost += take*float(rate or 0); alloc.append((lid,take,float(rate or 0))); rem-=take
        if rem>1e-9: return 0,0,[],f'Insufficient {item} in {department}. Short by {rem:g} {base}'
        total += cost; details.append((item,need_base,base,cost,alloc))
    sales_price=float(sp or 0)*float(qty_sold or 0)
    return total,sales_price,details,''

def refresh_recipe_dropdowns(*_):
    deps=[r[0] for r in conn.execute('SELECT name FROM departments ORDER BY name')]
    items=[r[0] for r in conn.execute('SELECT name FROM items ORDER BY name')]
    subs=['[SUB] '+r[0] for r in conn.execute("SELECT name FROM recipes WHERE COALESCE(recipe_type,'MENU')='SUB' ORDER BY name")]
    recipe_es['department']['values']=deps; recipe_es['item']['values']=subs+items

def refresh_recipe_tree():
    recipe_tv.delete(*recipe_tv.get_children())
    for rid,name,dep,sp,rt,yq,yu in conn.execute("SELECT id,name,department,selling_price,COALESCE(recipe_type,'MENU'),COALESCE(yield_qty,0),COALESCE(yield_uom,'') FROM recipes ORDER BY COALESCE(recipe_type,'MENU') DESC,name"):
        recipe_tv.insert('', 'end', values=(rid,name,rt,dep,f'₹{float(sp or 0):,.2f}' if rt!='SUB' else '',(f'{float(yq):g} {yu}' if rt=='SUB' else '')))

def load_recipe(_=None):
    s=recipe_tv.selection()
    if not s:return
    rid=int(recipe_tv.item(s[0],'values')[0]); recipe_selected[0]=rid
    row=conn.execute("SELECT name,department,selling_price,COALESCE(recipe_type,'MENU'),COALESCE(yield_qty,0),COALESCE(yield_uom,'') FROM recipes WHERE id=?",(rid,)).fetchone()
    if not row:return
    recipe_es['name'].delete(0,'end'); recipe_es['name'].insert(0,row[0]); recipe_es['department'].set(row[1] or ''); recipe_es['selling_price'].delete(0,'end'); recipe_es['selling_price'].insert(0,row[2])
    recipe_es['recipe_type'].set(row[3]); recipe_es['yield_qty'].delete(0,'end'); recipe_es['yield_qty'].insert(0,(f'{float(row[4]):g}' if float(row[4] or 0) else '')); recipe_es['yield_uom'].set(row[5])
    recipe_cart.clear(); recipe_cart_tv.delete(*recipe_cart_tv.get_children())
    for item,q,uom,lt in conn.execute("SELECT item,qty,uom,COALESCE(line_type,'ITEM') FROM recipe_lines WHERE recipe_id=? ORDER BY id",(rid,)):
        shown=('[SUB] '+item) if str(lt).upper()=='RECIPE' else item
        recipe_cart.append((shown,float(q),uom)); recipe_cart_tv.insert('','end',values=(shown,q,uom))

def add_recipe_line():
    item=recipe_es['item'].get().strip(); uom=recipe_es['uom'].get().strip()
    try:q=float(recipe_es['qty'].get().strip() or 0)
    except:return messagebox.showerror('Recipe','Ingredient Qty must be numeric.')
    if not item or not uom or q<=0:return messagebox.showerror('Recipe','Select Item, UOM and enter Qty.')
    recipe_cart.append((item,q,uom)); recipe_cart_tv.insert('','end',values=(item,q,uom)); recipe_es['qty'].delete(0,'end')

def remove_recipe_line():
    s=recipe_cart_tv.selection()
    if not s: return messagebox.showerror('Recipe','Select an ingredient line to remove.')
    idx=recipe_cart_tv.index(s[0])
    if 0<=idx<len(recipe_cart): recipe_cart.pop(idx)
    recipe_cart_tv.delete(s[0])

def save_recipe():
    name=recipe_es['name'].get().strip(); dep=recipe_es['department'].get().strip()
    rtype=(recipe_es['recipe_type'].get().strip().upper() or 'MENU')
    try:sp=float(recipe_es['selling_price'].get().strip() or 0)
    except:return messagebox.showerror('Recipe','Selling Price must be numeric.')
    try:yq=float(recipe_es['yield_qty'].get().strip() or 0)
    except:return messagebox.showerror('Recipe','Yield Qty must be numeric.')
    yu=recipe_es['yield_uom'].get().strip().upper()
    if not name:return messagebox.showerror('Recipe','Recipe Name is required.')
    if rtype=='MENU' and not dep:return messagebox.showerror('Recipe','Department is required for a MENU recipe.')
    if rtype=='SUB' and (yq<=0 or not yu):return messagebox.showerror('Recipe','A SUB recipe needs Yield Qty and Yield UOM (example: 2000 G or 5 LTR).')
    if not recipe_cart:return messagebox.showerror('Recipe','Add at least one ingredient.')
    if rtype=='SUB': sp=0.0
    try:
        if recipe_selected[0]:
            if not admin_approval('Edit a saved Recipe'): return
            rid=recipe_selected[0]
            old=conn.execute("SELECT name FROM recipes WHERE id=?",(rid,)).fetchone()
            conn.execute("UPDATE recipes SET name=?,department=?,selling_price=?,recipe_type=?,yield_qty=?,yield_uom=? WHERE id=?",(name,dep,sp,rtype,yq,yu,rid)); conn.execute("DELETE FROM recipe_lines WHERE recipe_id=?",(rid,))
            if old and old[0]!=name: conn.execute("UPDATE recipe_lines SET item=? WHERE COALESCE(line_type,'ITEM')='RECIPE' AND item=?",(name,old[0]))
        else:
            cur=conn.execute("INSERT INTO recipes(name,department,selling_price,recipe_type,yield_qty,yield_uom) VALUES(?,?,?,?,?,?)",(name,dep,sp,rtype,yq,yu)); rid=cur.lastrowid
        for item,q,uom in recipe_cart:
            lt='ITEM'; it=item
            if str(item).startswith('[SUB] '): lt='RECIPE'; it=str(item)[6:].strip()
            conn.execute("INSERT INTO recipe_lines(recipe_id,item,qty,uom,line_type) VALUES(?,?,?,?,?)",(rid,it,q,uom,lt))
        _chk={}; _err=_explode_recipe(rid,1.0,_chk)
        if _err:
            conn.rollback(); return messagebox.showerror('Recipe',_err)
        conn.commit(); recipe_cart.clear(); recipe_cart_tv.delete(*recipe_cart_tv.get_children()); recipe_selected[0]=None
        for k in ('name','selling_price','yield_qty'): recipe_es[k].delete(0,'end')
        recipe_es['department'].set(''); recipe_es['recipe_type'].set('MENU'); recipe_es['yield_uom'].set('')
        refresh_recipe_tree(); refresh_recipe_dropdowns(); refresh_sales_dropdowns(); messagebox.showinfo('Recipe','Recipe saved successfully.')
    except Exception as ex: conn.rollback(); messagebox.showerror('Recipe Error',str(ex))

@_needs_admin('Delete a Recipe')
def delete_recipe():
    s=recipe_tv.selection()
    if not s:return
    rid=int(recipe_tv.item(s[0],'values')[0])
    used=conn.execute("SELECT COUNT(*) FROM recipe_lines WHERE COALESCE(line_type,'ITEM')='RECIPE' AND item=(SELECT name FROM recipes WHERE id=?)",(rid,)).fetchone()[0]
    if used: return messagebox.showerror('Delete Recipe',f'This SUB recipe is used inside {used} other recipe line(s). Remove it from those recipes first.')
    if messagebox.askyesno('Delete Recipe','Delete selected recipe?'):
        conn.execute('DELETE FROM recipe_lines WHERE recipe_id=?',(rid,)); conn.execute('DELETE FROM recipes WHERE id=?',(rid,)); conn.commit(); recipe_selected[0]=None; refresh_recipe_tree(); refresh_sales_dropdowns()

def refresh_sales_dropdowns(*_):
    sales_es['department']['values']=[r[0] for r in conn.execute('SELECT name FROM departments ORDER BY name')]
    sales_es['recipe']['values']=[r[0] for r in conn.execute("SELECT name FROM recipes WHERE COALESCE(recipe_type,'MENU')='MENU' ORDER BY name")]

def sales_preview(*_):
    try:q=float(sales_es['qty'].get().strip() or 0)
    except:q=0
    dep=sales_es['department'].get().strip(); rec=sales_es['recipe'].get().strip()
    if q<=0 or not dep or not rec:
        sales_preview_lbl.config(text='Sales: ₹0.00 | Material Cost: ₹0.00 | Gross Margin: ₹0.00'); return
    cost,sales,details,err=recipe_cost_preview(rec,dep,q)
    if err:sales_preview_lbl.config(text=f'Cannot calculate: {err}'); return
    sales_es['sale_price'].delete(0,'end'); row=conn.execute('SELECT selling_price FROM recipes WHERE name=?',(rec,)).fetchone(); sales_es['sale_price'].insert(0,f'{float(row[0] or 0):g}' if row else '0')
    sales_preview_lbl.config(text=f'Sales: ₹{sales:,.2f} | Material Cost: ₹{cost:,.2f} | Gross Margin: ₹{sales-cost:,.2f}')

def save_sale():
    dt=sales_es['dt'].get().strip(); dep=sales_es['department'].get().strip(); rec=sales_es['recipe'].get().strip()
    try:q=float(sales_es['qty'].get().strip() or 0)
    except:return messagebox.showerror('Sales','Qty Sold must be numeric.')
    if not parse_date(dt) or not dep or not rec or q<=0:return messagebox.showerror('Sales','Date, Department, Recipe and Qty Sold are required.')
    cost,sales,details,err=recipe_cost_preview(rec,dep,q)
    if err:return messagebox.showerror('Sales',err)
    try:
        sp=float(sales_es['sale_price'].get().strip() or 0); total_sales=sp*q; margin=total_sales-cost
        cur=conn.execute("INSERT INTO sales(dt,department,recipe,qty,sale_price,total_sales,total_cost,gross_margin) VALUES(?,?,?,?,?,?,?,?)",(dt,dep,rec,q,sp,total_sales,cost,margin)); sid=cur.lastrowid
        for item,need,base,icost,allocs in details:
            for lid,take,rate in allocs:
                conn.execute("UPDATE department_stock_lots SET remaining_base=remaining_base-? WHERE id=?",(take,lid)); conn.execute("INSERT INTO sales_allocations(sale_id,lot_id,item,qty_base,rate,cost) VALUES(?,?,?,?,?,?)",(sid,lid,item,take,rate,take*rate))
        conn.commit(); refresh_sales(); dashboard(); messagebox.showinfo('Sale Saved',f'{rec}: {q:g} sold. Material Cost ₹{cost:,.2f}.')
        sales_es['qty'].delete(0,'end'); sales_preview()
    except Exception as ex: conn.rollback(); messagebox.showerror('Sales Error',str(ex))

def refresh_sales():
    sales_tv.delete(*sales_tv.get_children())
    for r in conn.execute("SELECT id,substr(dt,1,10),department,recipe,qty,sale_price,total_sales,total_cost,gross_margin FROM sales ORDER BY dt DESC,id DESC"):
        sales_tv.insert('','end',values=(r[0],r[1],r[2],r[3],r[4],f'₹{float(r[5] or 0):,.2f}',f'₹{float(r[6] or 0):,.2f}',f'₹{float(r[7] or 0):,.2f}',f'₹{float(r[8] or 0):,.2f}'))

@_needs_admin('Delete a Sale (returns stock)')
def delete_sale():
    s=sales_tv.selection()
    if not s:return
    sid=int(sales_tv.item(s[0],'values')[0])
    if not messagebox.askyesno('Delete Sale','Delete selected sale and return consumed department stock?'):return
    try:
        for lid,q in conn.execute('SELECT lot_id,qty_base FROM sales_allocations WHERE sale_id=?',(sid,)):
            conn.execute('UPDATE department_stock_lots SET remaining_base=remaining_base+? WHERE id=?',(q,lid))
        conn.execute('DELETE FROM sales WHERE id=?',(sid,)); conn.commit(); refresh_sales(); dashboard()
    except Exception as ex: conn.rollback(); messagebox.showerror('Delete Sale Error',str(ex))

# Recipe Master tab
f=ttk.Frame(nb); nb.add(f,text='Recipe Master')
recipe_es={}
rf=ttk.LabelFrame(f,text='Recipe Header',padding=8); rf.pack(fill='x',padx=10,pady=8)
for i,(k,l) in enumerate([('name','Recipe Name'),('department','Department'),('selling_price','Selling Price'),('item','Ingredient Item'),('qty','Qty'),('uom','UOM')]):
    ttk.Label(rf,text=l).grid(row=0,column=i*2,padx=4,pady=3)
    if k in ('department','item','uom'): e=ttk.Combobox(rf,width=17,state='readonly' if k!='item' else 'normal')
    else:e=ttk.Entry(rf,width=17)
    e.grid(row=0,column=i*2+1,padx=4,pady=3); recipe_es[k]=e
recipe_es['uom']['values']=uoms
for _i,(_k,_l) in enumerate([('recipe_type','Recipe Type'),('yield_qty','Yield Qty (SUB only)'),('yield_uom','Yield UOM (SUB only)')]):
    ttk.Label(rf,text=_l).grid(row=1,column=_i*2,padx=4,pady=3)
    _e=ttk.Entry(rf,width=17) if _k=='yield_qty' else ttk.Combobox(rf,width=17,state='readonly')
    _e.grid(row=1,column=_i*2+1,padx=4,pady=3); recipe_es[_k]=_e
recipe_es['recipe_type']['values']=['MENU','SUB']; recipe_es['recipe_type'].set('MENU'); recipe_es['yield_uom']['values']=uoms
ttk.Label(rf,text='MENU = dish you sell.   SUB = base / gravy / prep with a Yield (ex: 2000 G). Add a SUB inside a MENU recipe as "[SUB] name" with its own qty + UOM.',foreground='#0f766e').grid(row=2,column=0,columnspan=12,sticky='w',padx=4,pady=2)
recipe_cart_tv=ttk.Treeview(f,columns=('item','qty','uom'),show='headings',height=6)
for k,l,w in [('item','Ingredient Item',240),('qty','Qty per Recipe',120),('uom','UOM',100)]:recipe_cart_tv.heading(k,text=l);recipe_cart_tv.column(k,width=w)
recipe_cart_tv.pack(fill='x',padx=10,pady=5)
rb=ttk.Frame(f);rb.pack(pady=5)
ttk.Button(rb,text='ADD INGREDIENT',command=add_recipe_line).pack(side='left',padx=4)
ttk.Button(rb,text='REMOVE SELECTED INGREDIENT',command=remove_recipe_line).pack(side='left',padx=4)
ttk.Button(rb,text='SAVE RECIPE',command=save_recipe,style='Save.TButton').pack(side='left',padx=4)
ttk.Button(rb,text='DELETE RECIPE',command=delete_recipe,style='Delete.TButton').pack(side='left',padx=4)
recipe_tv=ttk.Treeview(f,columns=('id','name','type','department','price','yield'),show='headings',height=12)
for k,l,w in [('id','ID',50),('name','Recipe',260),('type','Type',70),('department','Department',150),('price','Selling Price',110),('yield','Yield (SUB)',110)]:recipe_tv.heading(k,text=l);recipe_tv.column(k,width=w)
recipe_tv.pack(fill='both',expand=True,padx=10,pady=5);recipe_tv.bind('<Double-1>',load_recipe)
refresh_recipe_dropdowns();refresh_recipe_tree()

# Sales Entry tab
f=ttk.Frame(nb); nb.add(f,text='Sales Entry')
sales_es={}
sf=ttk.LabelFrame(f,text='Record Sale',padding=8);sf.pack(fill='x',padx=10,pady=8)
for i,(k,l) in enumerate([('dt','Sale Date (YYYY-MM-DD)'),('department','Department'),('recipe','Recipe'),('qty','Qty Sold'),('sale_price','Sale Price / Unit')]):
    ttk.Label(sf,text=l).grid(row=0,column=i*2,padx=4,pady=3)
    if k in ('department','recipe'):e=ttk.Combobox(sf,width=18,state='readonly')
    else:e=ttk.Entry(sf,width=18)
    e.grid(row=0,column=i*2+1,padx=4,pady=3);sales_es[k]=e
sales_es['dt'].insert(0,today())
sales_preview_lbl=ttk.Label(sf,text='Sales: ₹0.00 | Material Cost: ₹0.00 | Gross Margin: ₹0.00',font=('Segoe UI',10,'bold'));sales_preview_lbl.grid(row=1,column=0,columnspan=10,pady=8)
sb=ttk.Frame(f);sb.pack(pady=5)
ttk.Button(sb,text='SAVE SALE',command=save_sale,style='Save.TButton').pack(side='left',padx=4)
ttk.Button(sb,text='DELETE SALE / RETURN STOCK',command=delete_sale,style='Delete.TButton').pack(side='left',padx=4)
sales_tv=ttk.Treeview(f,columns=('id','date','department','recipe','qty','price','sales','cost','margin'),show='headings',height=18)
for k,l,w in [('id','ID',50),('date','Date',100),('department','Department',140),('recipe','Recipe',220),('qty','Qty Sold',80),('price','Sale Price',100),('sales','Sales',110),('cost','Material Cost',120),('margin','Gross Margin',120)]:sales_tv.heading(k,text=l);sales_tv.column(k,width=w)
sales_tv.pack(fill='both',expand=True,padx=10,pady=5)
for k in ('department','recipe','qty'):sales_es[k].bind('<KeyRelease>',sales_preview,add='+')
sales_es['recipe'].bind('<<ComboboxSelected>>',sales_preview,add='+');sales_es['department'].bind('<<ComboboxSelected>>',sales_preview,add='+')
refresh_sales_dropdowns();refresh_sales()
rebuild_department_stock_lots()
_heal_missing_items()

# ---------- Expenses tab (V5) - feeds Profit & Loss ----------
f=ttk.Frame(nb); nb.add(f,text='Expenses')
exp_es={}
EXP_CATS=['SALARY','RENT','ELECTRICITY','WATER','GAS / FUEL','REPAIRS & MAINTENANCE','MARKETING','PACKAGING','TRANSPORT','LICENSE / TAX','COMMISSION (ZOMATO/SWIGGY)','OTHER']
ef=ttk.LabelFrame(f,text='Add Expense (rent, salary, electricity, gas ... used in Profit & Loss)',padding=8); ef.pack(fill='x',padx=10,pady=8)
for _i,(_k,_l) in enumerate([('dt','Date (YYYY-MM-DD)'),('category','Category'),('department','Department (optional)'),('description','Description'),('amount','Amount \u20b9')]):
    ttk.Label(ef,text=_l).grid(row=0,column=_i*2,padx=4,pady=3)
    _e=ttk.Combobox(ef,width=20) if _k=='category' else (ttk.Combobox(ef,width=18,state='readonly') if _k=='department' else ttk.Entry(ef,width=(30 if _k=='description' else 18)))
    _e.grid(row=0,column=_i*2+1,padx=4,pady=3); exp_es[_k]=_e
exp_es['category']['values']=EXP_CATS; exp_es['dt'].insert(0,today())
def refresh_expenses_dropdowns(*_):
    exp_es['department']['values']=['']+[r[0] for r in conn.execute('SELECT name FROM departments ORDER BY name')]
def refresh_expenses():
    exp_tv.delete(*exp_tv.get_children()); tot=0.0
    for r in conn.execute("SELECT id,substr(dt,1,10),category,COALESCE(department,''),COALESCE(description,''),COALESCE(amount,0) FROM expenses ORDER BY dt DESC,id DESC"):
        exp_tv.insert('','end',values=(r[0],r[1],r[2],r[3],r[4],f'\u20b9{float(r[5]):,.2f}')); tot+=float(r[5])
    exp_total_lbl.config(text=f'Total Expenses (all dates): \u20b9{tot:,.2f}')
def save_expense():
    dt=exp_es['dt'].get().strip(); cg=exp_es['category'].get().strip().upper(); dp=exp_es['department'].get().strip(); ds=exp_es['description'].get().strip()
    try: am=float(exp_es['amount'].get().strip() or 0)
    except Exception: return messagebox.showerror('Expense','Amount must be numeric.')
    if not parse_date(dt) or not cg or am<=0: return messagebox.showerror('Expense','Date (YYYY-MM-DD), Category and Amount are required.')
    try:
        conn.execute("INSERT INTO expenses(dt,category,department,description,amount) VALUES(?,?,?,?,?)",(dt,cg,dp,ds,am)); conn.commit()
        for _k in ('description','amount'): exp_es[_k].delete(0,'end')
        refresh_expenses()
    except Exception as ex: conn.rollback(); messagebox.showerror('Expense Error',str(ex))
@_needs_admin('Delete an Expense')
def delete_expense():
    s=exp_tv.selection()
    if not s: return messagebox.showerror('Expense','Select an expense row first.')
    if not messagebox.askyesno('Delete Expense','Delete the selected expense?'): return
    try: conn.execute('DELETE FROM expenses WHERE id=?',(int(exp_tv.item(s[0],'values')[0]),)); conn.commit(); refresh_expenses()
    except Exception as ex: conn.rollback(); messagebox.showerror('Expense Error',str(ex))
eb=ttk.Frame(f); eb.pack(pady=5)
ttk.Button(eb,text='SAVE EXPENSE',command=save_expense,style='Save.TButton').pack(side='left',padx=4)
ttk.Button(eb,text='DELETE SELECTED',command=delete_expense,style='Delete.TButton').pack(side='left',padx=4)
exp_tv=ttk.Treeview(f,columns=('id','date','category','department','description','amount'),show='headings',height=16)
for _k,_l,_w in [('id','ID',50),('date','Date',100),('category','Category',200),('department','Department',150),('description','Description',320),('amount','Amount',120)]: exp_tv.heading(_k,text=_l); exp_tv.column(_k,width=_w)
exp_tv.pack(fill='both',expand=True,padx=10,pady=5)
exp_total_lbl=ttk.Label(f,text='Total Expenses (all dates): \u20b90.00',font=('Segoe UI',10,'bold')); exp_total_lbl.pack(anchor='w',padx=12,pady=4)
refresh_expenses_dropdowns(); refresh_expenses()


# Wastage with FIFO amount calculation
f=ttk.Frame(nb); nb.add(f,text='Wastage'); waste_form=ttk.Frame(f); waste_form.pack(pady=8)
waste_es={}
for i,(k,l) in enumerate([('item','Item'),('qty','Qty'),('unit','Unit'),('reason','Reason')]):
    ttk.Label(waste_form,text=l).grid(row=i,column=0,padx=6,pady=4)
    if k in ('item','unit'):
        e=ttk.Combobox(waste_form,width=31,state='readonly')
    else:
        e=ttk.Entry(waste_form,width=34)
    e.grid(row=i,column=1,padx=6,pady=4); waste_es[k]=e
waste_es['item'].bind('<<ComboboxSelected>>',lambda e:refresh_wastage_dropdowns())
waste_es['unit'].bind('<<ComboboxSelected>>',lambda e:preview_wastage())
waste_es['qty'].bind('<KeyRelease>',lambda e:preview_wastage())
waste_price_lbl=ttk.Label(waste_form,text='Wastage Amount: ₹0.00',font=('Segoe UI',10,'bold')); waste_price_lbl.grid(row=4,column=0,columnspan=2,pady=5)
waste_tv=ttk.Treeview(f,columns=('id','date','item','qty','unit','reason','amount'),show='headings',height=16)
for k,l,w in [('id','ID',50),('date','Date',145),('item','Item',150),('qty','Qty',85),('unit','Unit',80),('reason','Reason',180),('amount','Total Amount',110)]: waste_tv.heading(k,text=l); waste_tv.column(k,width=w)
waste_tv.pack(fill='both',expand=True,padx=8)
waste_total_lbl=ttk.Label(f,text='Total Wastage Amount: ₹0.00',font=('Segoe UI',10,'bold')); waste_total_lbl.pack(anchor='w',padx=12,pady=4)
waste_selected=[None]

def refresh_wastage_dropdowns(*_):
    items=[r[0] for r in conn.execute('SELECT name FROM items ORDER BY name')]
    waste_es['item']['values']=items
    item=waste_es['item'].get().strip()
    if item:
        pack,cap,base=item_info(item)
        vals=[x for x in [pack,base] if x]
        if str(base).upper()=='KG': vals.append('G')
        if str(base).upper()=='LTR': vals.append('ML')
        waste_es['unit']['values']=list(dict.fromkeys(vals))
        if waste_es['unit'].get() not in waste_es['unit']['values']: waste_es['unit'].set(base or pack or '')
    else:
        waste_es['unit']['values']=[]; waste_es['unit'].set('')
    preview_wastage()

def wastage_fifo_cost(item, qty, unit, before_id=None, event_dt=None):
    if not item or qty<=0: return 0.0
    need=qty_to_base(item,qty,unit)
    lots=fifo_lots(item)
    if event_dt is None: event_dt=datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    tx=[]
    _bm=_baseline_meta(item)
    _iq="SELECT id,dt,issue_qty_base FROM issues WHERE item=?"; _ip=[item]
    if _bm[0] and _bm[3]: _iq += " AND id>?"; _ip.append(_bm[3])
    elif _bm[0]: _iq += " AND dt>?"; _ip.append(_bm[0])
    for iid,dt,bqty in conn.execute(_iq+" ORDER BY dt,id",tuple(_ip)):
        if str(dt) <= str(event_dt):
            tx.append((str(dt),'issue',int(iid),float(bqty or 0)))
    q="SELECT id,dt,qty,unit FROM wastage WHERE item=?"
    args=[item]
    if _bm[0] and _bm[4]: q += " AND id>?"; args.append(_bm[4])
    elif _bm[0]: q += " AND dt>?"; args.append(_bm[0])
    if before_id is not None:
        q+=" AND id<?"; args.append(before_id)
    for wid,dt,wq,wu in conn.execute(q,args):
        if str(dt) <= str(event_dt):
            tx.append((str(dt),'wastage',int(wid),qty_to_base(item,float(wq or 0),wu)))
    tx.sort(key=lambda x:(x[0],0 if x[1]=='issue' else 1,x[2]))
    for dt,typ,tid,bqty in tx:
        n=bqty
        if n<=0: continue
        for lot in _fifo_order(lots,dt):
            if n<=1e-9: break
            take=min(n,lot['left']); lot['left']-=take; n-=take
    cost=0.0
    for lot in _fifo_order(lots,str(event_dt)):
        if need<=1e-9: break
        take=min(need,lot['left'])
        if take>1e-9:
            cost += take*float(lot['rate'] or 0); need-=take
    return cost

def backfill_wastage_amounts():
    rows=list(conn.execute("SELECT id,item,qty,unit,dt FROM wastage ORDER BY dt,id"))
    changed=False
    for wid,item,qty,unit,dt in rows:
        try:
            amt=wastage_fifo_cost(item,float(qty or 0),unit,wid,dt)
        except (ValueError,TypeError):
            # Legacy wastage rows may predate the Item Master conversion fields.
            # Keep startup safe and leave their cost at zero until the item is configured.
            amt=0.0
        old=conn.execute('SELECT COALESCE(amount,0) FROM wastage WHERE id=?',(wid,)).fetchone()[0]
        if abs(float(old or 0)-amt)>0.000001:
            conn.execute('UPDATE wastage SET amount=? WHERE id=?',(amt,wid)); changed=True
    if changed: conn.commit()

backfill_wastage_amounts()

def preview_wastage(*_):
    item=waste_es['item'].get().strip(); unit=waste_es['unit'].get().strip(); q=waste_es['qty'].get().strip()
    try: qty=float(q or 0)
    except: qty=0
    amt=wastage_fifo_cost(item,qty,unit) if item and unit and qty>0 else 0
    waste_price_lbl.config(text=f'Wastage Amount: ₹{amt:,.2f}')

@_fast_read
def refresh_wastage():
    waste_tv.delete(*waste_tv.get_children())
    rows=list(conn.execute("SELECT id,dt,item,qty,unit,reason,COALESCE(amount,0) FROM wastage ORDER BY id DESC"))
    total=0.0
    for r in rows:
        amt=float(r[6] or 0)
        if amt<=0 and float(r[3] or 0)>0: amt=wastage_fifo_cost(r[2],float(r[3]),r[4],r[0])
        waste_tv.insert('','end',values=r[:6]+(f'₹{amt:,.2f}',)); total+=amt
    waste_total_lbl.config(text=f'Total Wastage Amount: ₹{total:,.2f}')

def clear_wastage():
    waste_selected[0]=None
    for e in waste_es.values(): e.delete(0,'end')
    waste_price_lbl.config(text='Wastage Amount: ₹0.00'); refresh_wastage_dropdowns()

def save_wastage():
    try:
        item=waste_es['item'].get().strip(); qty=float(waste_es['qty'].get().strip() or 0); unit=waste_es['unit'].get().strip(); reason=waste_es['reason'].get().strip()
        if not item: return messagebox.showerror('Error','Item is required.')
        if not unit: return messagebox.showerror('Error','Unit is required.')
        if qty<=0: return messagebox.showerror('Error','Qty must be greater than 0.')
        amount=wastage_fifo_cost(item,qty,unit)
        if waste_selected[0]:
            if not admin_approval('Edit a Wastage entry'): return
            conn.execute('UPDATE wastage SET item=?,qty=?,unit=?,reason=?,amount=? WHERE id=?',(item,qty,unit,reason,amount,waste_selected[0]))
        else:
            conn.execute("INSERT INTO wastage(dt,item,qty,unit,reason,amount) VALUES(datetime('now','localtime'),?,?,?,?,?)",(item,qty,unit,reason,amount))
        conn.commit(); clear_wastage(); refresh_wastage(); stock(); show_report()
    except Exception as ex:
        conn.rollback(); messagebox.showerror('Wastage Error',str(ex))

def edit_wastage(_=None):
    ss=waste_tv.selection()
    if not ss:return
    v=waste_tv.item(ss[0],'values'); waste_selected[0]=int(v[0])
    waste_es['item'].set(v[2]); refresh_wastage_dropdowns(); waste_es['qty'].delete(0,'end'); waste_es['qty'].insert(0,v[3]); waste_es['unit'].set(v[4]); waste_es['reason'].delete(0,'end'); waste_es['reason'].insert(0,v[5]); preview_wastage()

@_needs_admin('Delete a Wastage entry')
def delete_wastage():
    ss=waste_tv.selection()
    if ss and messagebox.askyesno('Delete','Delete selected wastage record?'):
        conn.execute('DELETE FROM wastage WHERE id=?',(waste_tv.item(ss[0],'values')[0],)); conn.commit(); refresh_wastage(); stock(); show_report(); clear_wastage()

wb=ttk.Frame(f); wb.pack(pady=6)
for txt,cmd in [('SAVE',save_wastage),('EDIT SELECTED',edit_wastage),('DELETE',delete_wastage),('CLEAR',clear_wastage)]: ttk.Button(wb,text=txt,command=cmd).pack(side='left',padx=4)
refresh_wastage_dropdowns(); waste_tv.bind('<Double-1>',edit_wastage); refresh_wastage()
# Opening Stock - Purchase UOM + Conversion Qty + Stock UOM UI; keep legacy DB columns for compatibility.
f=ttk.Frame(nb); nb.add(f,text='Opening Stock'); form=ttk.Frame(f); form.pack(pady=8)
os_fields=['dt','item','brand','category','pack_type','pack_size','stock_uom','qty','rate','gst','expiry_date']
os_labels=['Opening Stock Date (YYYY-MM-DD)','Item','Brand','Item Category','Purchase UOM','Conversion Qty','Stock UOM','Qty (Purchase UOM)','Rate / Purchase UOM','GST %','Expiry Date (YYYY-MM-DD)']
os_es={}
for i,(k,l) in enumerate(zip(os_fields,os_labels)):
    ttk.Label(form,text=l).grid(row=i,column=0,padx=6,pady=3,sticky='e')
    if k in ('item','brand','category'):
        e=ttk.Combobox(form,width=31,state='normal')
    elif k=='pack_type':
        e=ttk.Combobox(form,width=31,values=pack_sizes,state='readonly')
    elif k=='pack_size_uom':
        e=ttk.Combobox(form,width=31,values=uoms,state='readonly')
    elif k=='stock_uom':
        e=ttk.Combobox(form,width=31,values=uoms,state='normal')
    else:
        e=ttk.Entry(form,width=34)
    e.grid(row=i,column=1,padx=6,pady=3); os_es[k]=e
os_es['dt'].insert(0,today())
os_search_bar=ttk.Frame(f); os_search_bar.pack(fill='x',padx=8,pady=(2,4))
ttk.Label(os_search_bar,text='SEARCH (Item / Brand / Category / Date):',font=('Segoe UI',9,'bold')).pack(side='left',padx=(0,6))
os_search_entry=ttk.Entry(os_search_bar,width=40); os_search_entry.pack(side='left',padx=4)
ttk.Button(os_search_bar,text='SEARCH',command=lambda: refresh_opening()).pack(side='left',padx=4)
ttk.Button(os_search_bar,text='CLEAR SEARCH',command=lambda: (os_search_entry.delete(0,'end'),refresh_opening())).pack(side='left',padx=4)
os_search_entry.bind('<KeyRelease>',lambda e: refresh_opening()); os_search_entry.bind('<Return>',lambda e: refresh_opening())
os_tv=ttk.Treeview(f,columns=('id',)+tuple(os_fields),show='headings',height=10)
os_widths={'dt':125,'item':145,'brand':100,'category':110,'pack_type':95,'pack_size':95,'stock_uom':95,'qty':100,'rate':110,'gst':60,'expiry_date':120}
for k,l in [('id','ID')]+list(zip(os_fields,os_labels)):
    os_tv.heading(k,text=l); os_tv.column(k,width=55 if k=='id' else os_widths.get(k,110))
os_tv.pack(fill='both',expand=True,padx=8); os_selected=[None]
def refresh_opening_dropdowns(*_):
    items=[r[0] for r in conn.execute('SELECT name FROM items ORDER BY name')]; cats=[r[0] for r in conn.execute('SELECT name FROM categories WHERE UPPER(TRIM(name))<>\'UNCATEGORIZED\' ORDER BY name')]
    os_es['item']['values']=items; os_es['category']['values']=cats
    item=os_es['item'].get().strip()
    if item:
        row=conn.execute("SELECT category,COALESCE(brand,''),COALESCE(pack_size,''),COALESCE(pack_qty,1),COALESCE(NULLIF(pack_capacity_uom,''),NULLIF(uom,''),unit),COALESCE(NULLIF(uom,''),unit),gst FROM items WHERE name=?",(item,)).fetchone()
        if row:
            cat,brand,ptype,psize,psuom,suom,gst=row
            vbrands=[r[0] for r in conn.execute("SELECT DISTINCT brand FROM item_vendors WHERE item=? AND COALESCE(brand,'')<>'' ORDER BY brand",(item,))]
            os_es['brand']['values']=vbrands or ([brand] if brand else [])
            os_es['brand'].set(brand or (vbrands[0] if len(vbrands)==1 else ''))
            os_es['category'].set(cat or '')
            os_es['pack_type'].set(ptype or '')
            os_es['pack_size'].delete(0,'end'); os_es['pack_size'].insert(0,str(psize or 1))
            os_es['stock_uom'].set(suom or psuom or '')
            os_es['gst'].delete(0,'end'); os_es['gst'].insert(0,str(gst or 0))
def clear_opening():
    _hide_item_list(); os_selected[0]=None
    for e in os_es.values(): e.configure(state='normal'); e.delete(0,'end')
    os_es['dt'].insert(0,today())
def refresh_opening():
    os_tv.delete(*os_tv.get_children())
    try: q=os_search_entry.get().strip().lower()
    except Exception: q=''
    for r in conn.execute("SELECT id,substr(dt,1,10),item,COALESCE(brand,''),category,COALESCE(pack_size,''),COALESCE(pack_qty,1),COALESCE(NULLIF(uom,''),NULLIF(pack_capacity_uom,''),unit),qty,rate,gst,expiry_date FROM opening_stock ORDER BY dt DESC,id DESC"):
        if q and q not in ' '.join(str(x) for x in (r[1],r[2],r[3],r[4])).lower(): continue
        os_tv.insert('','end',values=r)
def save_opening():
    try:
        dt=os_es['dt'].get().strip(); item=os_es['item'].get().strip(); brand=os_es['brand'].get().strip(); category=os_es['category'].get().strip(); ptype=os_es['pack_type'].get().strip().upper(); suom=os_es['stock_uom'].get().strip().upper(); qty=float(os_es['qty'].get().strip() or 0); psize=float(os_es['pack_size'].get().strip() or 1); rate=float(os_es['rate'].get().strip() or 0); gst=float(os_es['gst'].get().strip() or 0); expiry=os_es['expiry_date'].get().strip()
        if not parse_date(dt): return messagebox.showerror('Error','Opening Stock Date is required. Use date format YYYY-MM-DD.')
        if not item: return messagebox.showerror('Error','Item is required.')
        if not category: return messagebox.showerror('Error','Item Category is required.')
        if not ptype: return messagebox.showerror('Error','Pack Type is required.')
        if psize<=0: return messagebox.showerror('Error','Pack Size must be greater than 0.')
        if not suom: return messagebox.showerror('Error','Stock UOM is required.')
        if qty<=0: return messagebox.showerror('Error','Qty (Packs) must be greater than 0.')
        if rate<0: return messagebox.showerror('Error','Rate must be 0 or greater.')
        if gst<0 or gst>100: return messagebox.showerror('Error','GST % must be between 0 and 100.')
        if expiry and not parse_date(expiry): return messagebox.showerror('Error','Expiry Date must be YYYY-MM-DD.')
        _old_item=''
        if os_selected[0]:
            if not admin_approval('Edit an Opening Stock record'): return
            _old_item=(conn.execute('SELECT item FROM opening_stock WHERE id=?',(os_selected[0],)).fetchone() or [''])[0]
            conn.execute('UPDATE opening_stock SET dt=?,item=?,brand=?,category=?,pack_size=?,pack_qty=?,pack_capacity_uom=?,uom=?,qty=?,unit=?,rate=?,gst=?,expiry_date=? WHERE id=?',(dt,item,brand,category,ptype,psize,suom,suom,qty,suom,rate,gst,expiry,os_selected[0]))
        else:
            conn.execute('INSERT INTO opening_stock(dt,item,brand,category,pack_size,pack_qty,pack_capacity_uom,uom,qty,unit,rate,gst,expiry_date) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',(dt,item,brand,category,ptype,psize,suom,suom,qty,suom,rate,gst,expiry))
        conn.commit(); _heal_missing_items(); _opening_changed(item,_old_item); clear_opening(); refresh_opening(); refresh_items(); stock(); show_report(); dashboard()
    except Exception as ex:
        conn.rollback(); messagebox.showerror('Opening Stock Error',str(ex))
def edit_opening(_=None):
    s=os_tv.selection()
    if not s:return
    v=os_tv.item(s[0],'values'); os_selected[0]=int(v[0])
    for k,x in zip(os_fields,v[1:]): os_es[k].configure(state='normal'); os_es[k].delete(0,'end'); os_es[k].insert(0,x)
@_needs_admin('Delete an Opening Stock record')
def delete_opening():
    s=os_tv.selection()
    if s and messagebox.askyesno('Delete','Delete selected opening stock record?'):
        _oid=os_tv.item(s[0],'values')[0]; _oit=(conn.execute('SELECT item FROM opening_stock WHERE id=?',(_oid,)).fetchone() or [''])[0]
        conn.execute('DELETE FROM opening_stock WHERE id=?',(_oid,)); conn.commit(); _opening_changed(_oit); refresh_opening(); clear_opening(); stock(); show_report(); dashboard()

ob=ttk.Frame(f); ob.pack(pady=6)
for txt,cmd in [('SAVE',save_opening),('EDIT SELECTED',edit_opening),('DELETE',delete_opening),('CLEAR',clear_opening)]: ttk.Button(ob,text=txt,command=cmd).pack(side='left',padx=4)
ttk.Button(ob,text='EDIT SELECTED ITEM CATEGORY',command=lambda: edit_category_for_item((os_tv.item(os_tv.selection()[0],'values')[2] if os_tv.selection() else ''))).pack(side='left',padx=4)
os_es['item'].bind('<<ComboboxSelected>>',refresh_opening_dropdowns); os_es['item'].bind('<FocusOut>',lambda e: refresh_opening_dropdowns())
refresh_opening_dropdowns(); refresh_opening()

# Vendor type-ahead: typing part of a vendor name lists the matching vendors.
_vendor_names=lambda: [r[0] for r in conn.execute('SELECT name FROM suppliers ORDER BY name')]
for _vcb in (purchase_es.get('supplier'), vv.get('vendor')):
    try: attach_typeahead(_vcb,_vendor_names)
    except Exception: pass

# Enable type-to-search item lists across all transaction screens.
# Matching items appear automatically as the user types.
for _cb in (purchase_es.get('item'), issue_es.get('item'), waste_es.get('item'), os_es.get('item')):
    attach_item_autocomplete(_cb)


# Stock highlighting / expiry helpers
def stock_numbers(item):
    info=item_info(item); baseu=(info[2] if info else '') or ''
    base_dt,open_cut,purch_cut,issue_cut,waste_cut=_baseline_meta(item)
    op=0.0; pu=0.0
    op_sql="SELECT qty,COALESCE(pack_qty,1),COALESCE(pack_capacity_uom,''),COALESCE(NULLIF(uom,''),unit) FROM opening_stock WHERE item=?"
    pu_sql="SELECT qty,COALESCE(pack_qty,1),COALESCE(pack_capacity_uom,''),COALESCE(NULLIF(uom,''),'') FROM purchases WHERE item=?"
    op_params=(item,); pu_params=(item,)
    if base_dt and open_cut:
        op_sql += " AND id>?"; op_params=(item,open_cut)
        pu_sql += " AND id>?"; pu_params=(item,purch_cut)
    elif base_dt:
        op_sql += " AND dt>=?"; op_params=(item,base_dt)
        pu_sql += " AND dt>?"; pu_params=(item,base_dt)
    for q,pq,cu,u in conn.execute(op_sql,op_params):
        op += pack_to_base_qty(q,pq,cu or u,baseu or u)
    for q,pq,cu,u in conn.execute(pu_sql,pu_params):
        pu += pack_to_base_qty(q,pq,cu or u,baseu or u)
    if base_dt and issue_cut:
        iss=conn.execute("SELECT COALESCE(SUM(issue_qty_base),0) FROM issues WHERE item=? AND id>?",(item,issue_cut)).fetchone()[0]
        wa=0.0
        for q,u in conn.execute("SELECT qty,unit FROM wastage WHERE item=? AND id>?",(item,waste_cut)): wa += qty_to_base(item,float(q or 0),u)
    elif base_dt:
        iss=conn.execute("SELECT COALESCE(SUM(issue_qty_base),0) FROM issues WHERE item=? AND dt>?",(item,base_dt)).fetchone()[0]
        wa=0.0
        for q,u in conn.execute("SELECT qty,unit FROM wastage WHERE item=? AND dt>?",(item,base_dt)): wa += qty_to_base(item,float(q or 0),u)
    else:
        iss=conn.execute("SELECT COALESCE(SUM(issue_qty_base),0) FROM issues WHERE item=?",(item,)).fetchone()[0]
        wa=0.0
        for q,u in conn.execute("SELECT qty,unit FROM wastage WHERE item=?",(item,)): wa += qty_to_base(item,float(q or 0),u)
    return op,pu,iss,wa,op+pu-iss-wa

def current_stock_value(item,asof=None):
    """Return current stock value using ONLY the explicit rate on each FIFO lot.

    Rate is entered as rate per purchased pack/unit.  The lot rate is normalized
    to the base UOM by fifo_lots(), so partial issues (for example 200 ML from
    a 500 ML bottle) are valued proportionally.  A blank/zero rate is NEVER
    replaced with an older purchase rate or any other automatic rate.
    """
    lots=fifo_lots(item)
    if asof: lots=[l for l in lots if str(l.get('dt') or '')[:10]<=asof]   # stock value AS ON a date
    tx=[]
    base_dt,open_cut,purch_cut,issue_cut,waste_cut=_baseline_meta(item)
    iq="SELECT id,dt,issue_qty_base FROM issues WHERE item=?"
    ip=(item,)
    wq="SELECT id,dt,qty,unit FROM wastage WHERE item=?"
    wp=(item,)
    if base_dt and issue_cut:
        iq += " AND id>?"; ip=(item,issue_cut)
        wq += " AND id>?"; wp=(item,waste_cut)
    elif base_dt:
        iq += " AND dt>?"; ip=(item,base_dt)
        wq += " AND dt>?"; wp=(item,base_dt)
    for iid,dt,bqty in conn.execute(iq+" ORDER BY dt,id",ip):
        if asof and str(dt)[:10]>asof: continue
        tx.append((str(dt),0,int(iid),float(bqty or 0)))
    for wid,dt,wv,wu in conn.execute(wq+" ORDER BY dt,id",wp):
        if asof and str(dt)[:10]>asof: continue
        tx.append((str(dt),1,int(wid),qty_to_base(item,float(wv or 0),wu)))
    tx.sort(key=lambda x:(x[0],x[1],x[2]))
    for dt,typ,tid,need in tx:
        for lot in _fifo_order(lots,dt):
            if need<=1e-9: break
            take=min(need,lot['left']); lot['left']-=take; need-=take
    # If ANY remaining current-stock lot has no explicit rate, the current
    # stock value is intentionally unknown. Do NOT mix an old/other lot rate
    # into the value. The UI will show RATE MISSING and Stock Value = ₹0.00
    # until the user supplies a rate for the missing-rate lot(s).
    remaining=[lot for lot in lots if float(lot.get('left') or 0)>1e-9]
    if not remaining:
        return 0.0
    # Value only the lots that have an explicit positive rate.  A zero-rate
    # lot must NOT erase the value of other correctly-rated current lots.
    # This also prevents RATE MISSING from making the Total Stock Value wrong.
    rated=[lot for lot in remaining if float(lot.get('rate') or 0)>0]
    return sum(float(lot['left']) * float(lot['rate']) for lot in rated)

def expiry_for_item(item):
    # Only report future/current expiry dates. Expired lots are automatically moved to Wastage.
    dates=[]
    for table in ('opening_stock','purchases'):
        for (d,) in conn.execute(f"SELECT expiry_date FROM {table} WHERE item=? AND expiry_date IS NOT NULL AND expiry_date<>''",(item,)):
            if parse_date(d) and d >= today(): dates.append(d)
    return min(dates) if dates else ''

def _lot_remaining_at(lot, event_dt):
    """Return the remaining quantity of one FIFO lot at the end of event_dt."""
    item=lot['item']
    lots=fifo_lots(item)
    target=None
    for x in lots:
        if x['type']==lot['type'] and int(x['id'])==int(lot['id']):
            target=x
            break
    if target is None: return 0.0
    tx=[]
    _bm=_baseline_meta(item)
    _iq="SELECT id,dt,issue_qty_base FROM issues WHERE item=?"; _ip=[item]
    _wq="SELECT id,dt,qty,unit FROM wastage WHERE item=?"; _wp=[item]
    if _bm[0] and _bm[3]: _iq += " AND id>?"; _ip.append(_bm[3])
    elif _bm[0]: _iq += " AND dt>?"; _ip.append(_bm[0])
    if _bm[0] and _bm[4]: _wq += " AND id>?"; _wp.append(_bm[4])
    elif _bm[0]: _wq += " AND dt>?"; _wp.append(_bm[0])
    for iid,dt,bqty in conn.execute(_iq+" ORDER BY dt,id",tuple(_ip)):
        if str(dt) <= str(event_dt):
            tx.append((str(dt),0,int(iid),float(bqty or 0)))
    for wid,dt,wq,wu in conn.execute(_wq+" ORDER BY dt,id",tuple(_wp)):
        if str(dt) <= str(event_dt):
            tx.append((str(dt),1,int(wid),qty_to_base(item,float(wq or 0),wu)))
    tx.sort(key=lambda x:(x[0],x[1],x[2]))
    for dt,typ,tid,need in tx:
        if need<=1e-9: continue
        for x in _fifo_order(lots,dt):
            if need<=1e-9: break
            take=min(need,x['left']); x['left']-=take; need-=take
    return max(0.0,float(target['left'] or 0))

def auto_expire_to_wastage():
    """Automatically move remaining expired opening/purchase lots into Wastage once they expire."""
    now_date=today(); created=0
    source_rows=[]
    for typ,table in [('opening','opening_stock'),('purchase','purchases')]:
        cols='id,dt,item,qty,rate,pack_qty,pack_capacity_uom,uom,pack_size,expiry_date'
        for row in conn.execute(f"SELECT {cols} FROM {table} WHERE expiry_date IS NOT NULL AND expiry_date<>'' AND expiry_date<=? ORDER BY expiry_date,id",(now_date,)):
            source_rows.append((typ,table,row))
    _done={str(r[0]).split(' - ')[0].strip() for r in conn.execute("SELECT reason FROM wastage WHERE reason LIKE 'AUTO EXPIRY:%'").fetchall()}
    for typ,table,row in source_rows:
        sid,dt,item,qty,rate,pq,cap_uom,uom,pack_size,expiry=row
        marker=f'AUTO EXPIRY: {typ} {sid}'
        if marker in _done: continue
        info=item_info(item)
        baseu=(info[2] if info else uom) or uom or 'UNIT'
        base_total=pack_to_base_qty(qty,pq,cap_uom,uom)
        lot={'type':typ,'id':sid,'item':item}
        remaining=_lot_remaining_at(lot,str(expiry)+' 23:59:59')
        if remaining<=1e-9:
            continue
        amount=remaining*purchase_rate_per_base(pq,cap_uom,baseu,rate,pack_size)
        conn.execute("INSERT INTO wastage(dt,item,qty,unit,reason,amount) VALUES(?,?,?,?,?,?)",(str(expiry)+' 23:59:59',item,remaining,baseu,marker+' - '+str(expiry),amount))
        created+=1
    if created:
        conn.commit()
    return created

# Run on startup so expired stock is removed automatically without deleting purchase history.
auto_expire_to_wastage()

# Reports
last_report_data={'type':'','cols':[],'rows':[]}

def _report_html(typ,cols,rows,autoprint=False):
    import html as _h
    try: rest=get_restaurant_name()
    except Exception: rest=''
    flt=f'From {from_e.get()} to {to_e.get()}'
    for lbl,var in (('Department',dept_e),('Category',cat_e),('Vendor',vendor_e),('Item',item_e)):
        try:
            v=str(var.get()).strip()
            if v and v.upper()!='ALL': flt+=f'  |  {lbl}: {v}'
        except Exception: pass
    out=['<!doctype html><html><head><meta charset="utf-8"><title>'+_h.escape(typ)+'</title><style>',
         '@page{size:A4 landscape;margin:10mm}body{font-family:Segoe UI,Arial,sans-serif;font-size:11px;color:#111}',
         'h2{margin:0 0 2px 0}.meta{color:#555;margin-bottom:8px}table{border-collapse:collapse;width:100%}',
         'th{background:#e5e7eb;border:1px solid #9ca3af;padding:4px 5px;text-align:left}td{border:1px solid #d1d5db;padding:3px 5px}',
         'tr.tot td{font-weight:bold;background:#eef2ff}thead{display:table-header-group}tr{page-break-inside:avoid}</style></head><body>',
         f'<h2>{_h.escape(rest)}</h2><h3 style="margin:0">{_h.escape(typ)}</h3>',
         f'<div class="meta">{_h.escape(flt)}  |  Printed: {datetime.now().strftime("%Y-%m-%d %H:%M")}  |  {len(rows)} rows</div><table><thead><tr>']
    out+= [f'<th>{_h.escape(str(c))}</th>' for c in cols]; out.append('</tr></thead><tbody>')
    for r in rows:
        tot=str(r[0]).upper().startswith('GRAND TOTAL') if r else False
        out.append('<tr class="tot">' if tot else '<tr>')
        for v in r: out.append('<td>'+_h.escape('' if v is None else (f'{v:,.2f}' if isinstance(v,float) else str(v)))+'</td>')
        out.append('</tr>')
    out.append('</tbody></table>')
    if autoprint: out.append('<script>window.onload=function(){setTimeout(function(){window.print()},400)}</script>')
    out.append('</body></html>')
    return '\n'.join(out)

def print_report():
    import webbrowser,tempfile
    typ=last_report_data.get('type') or report_type.get(); cols=last_report_data.get('cols') or []; rows=last_report_data.get('rows') or []
    if not cols: return messagebox.showwarning('Print','Please click SHOW REPORT first.')
    try:
        p=os.path.join(tempfile.gettempdir(),'inventory_report_print.html')
        with open(p,'w',encoding='utf-8') as fh: fh.write(_report_html(typ,cols,rows,autoprint=True))
        webbrowser.open('file:///'+p.replace('\\','/'))
        messagebox.showinfo('Print','The report opened in your browser with the print window.\nChoose your printer there (or "Save as PDF").')
    except Exception as ex: messagebox.showerror('Print',str(ex))

def export_report_pdf():
    import webbrowser
    typ=last_report_data.get('type') or report_type.get(); cols=last_report_data.get('cols') or []; rows=last_report_data.get('rows') or []
    if not cols: return messagebox.showwarning('PDF','Please click SHOW REPORT first.')
    safe=''.join(ch if ch.isalnum() or ch in (' ','_','-') else '_' for ch in typ).strip().replace(' ','_') or 'Report'
    path=filedialog.asksaveasfilename(title='Save Report as PDF',initialfile=safe+'.pdf',defaultextension='.pdf',filetypes=[('PDF (*.pdf)','*.pdf')])
    if not path: return
    rng=f'{from_e.get()} to {to_e.get()}'
    try:
        data=wa.make_table_pdf(typ,rng,list(cols),[tuple(r) for r in rows])
        with open(path,'wb') as fh: fh.write(data)
        messagebox.showinfo('PDF','PDF saved:\n'+path)
        try: os.startfile(path)
        except Exception: pass
        return
    except Exception as ex: print('PDF via whatsapp_po failed:',ex)
    try:
        from reportlab.lib.pagesizes import A4, landscape
        from reportlab.platypus import SimpleDocTemplate, Table, TableStyle, Paragraph
        from reportlab.lib.styles import getSampleStyleSheet
        from reportlab.lib import colors
        doc=SimpleDocTemplate(path,pagesize=landscape(A4),leftMargin=18,rightMargin=18,topMargin=18,bottomMargin=18)
        data=[[str(c) for c in cols]]+[[('' if v is None else (f'{v:,.2f}' if isinstance(v,float) else str(v))) for v in r] for r in rows]
        t=Table(data,repeatRows=1); t.setStyle(TableStyle([('FONTSIZE',(0,0),(-1,-1),7),('GRID',(0,0),(-1,-1),0.3,colors.grey),('BACKGROUND',(0,0),(-1,0),colors.lightgrey)]))
        doc.build([Paragraph(typ+'  |  '+rng,getSampleStyleSheet()['Heading3']),t]); messagebox.showinfo('PDF','PDF saved:\n'+path); return
    except Exception as ex: print('PDF via reportlab failed:',ex)
    try:
        p=os.path.splitext(path)[0]+'.html'
        with open(p,'w',encoding='utf-8') as fh: fh.write(_report_html(typ,cols,rows,autoprint=True))
        webbrowser.open('file:///'+p.replace('\\','/'))
        messagebox.showinfo('PDF','A PDF library is not installed on this PC.\nThe report opened in your browser: press Print and choose "Save as PDF".')
    except Exception as ex: messagebox.showerror('PDF',str(ex))

def report_download_menu():
    cols=last_report_data.get('cols') or []; rows=last_report_data.get('rows') or []
    if not cols: return messagebox.showwarning('Download','Please click SHOW REPORT first.')
    typ=last_report_data.get('type') or report_type.get()
    win=tk.Toplevel(root); win.title('Download / Print'); win.transient(root); win.resizable(False,False)
    tk.Label(win,text=typ,font=('Segoe UI',12,'bold')).pack(padx=26,pady=(14,2))
    tk.Label(win,text=f'{len(rows)} rows  -  how do you want it?',fg='#555555').pack(padx=26,pady=(0,8))
    def go(fn): win.destroy(); fn()
    for txt,fn,col in [('EXCEL  (.xlsx)',export_report_excel,'#059669'),('PDF  (save file)',export_report_pdf,'#dc2626'),('PRINT',print_report,'#2563eb')]:
        tk.Button(win,text=txt,command=lambda f=fn:go(f),bg=col,fg='white',font=('Segoe UI',11,'bold'),width=24,pady=6).pack(padx=26,pady=4)
    tk.Button(win,text='CANCEL',command=win.destroy,width=24).pack(padx=26,pady=(6,14))
    try:
        win.update_idletasks(); win.geometry(f'+{root.winfo_rootx()+max(40,(root.winfo_width()-win.winfo_width())//2)}+{root.winfo_rooty()+120}')
    except Exception: pass
    win.grab_set()

def export_report_excel():
    typ=last_report_data.get('type') or report_type.get()
    cols=last_report_data.get('cols') or []
    rows=last_report_data.get('rows') or []
    if not cols:
        return messagebox.showwarning('Excel Export','Please click SHOW REPORT first.')
    safe=''.join(ch if ch.isalnum() or ch in (' ','_','-') else '_' for ch in typ).strip().replace(' ','_') or 'Report'
    path=filedialog.asksaveasfilename(title='Save Report as Excel',initialfile=safe+'.xlsx',defaultextension='.xlsx',filetypes=[('Excel Workbook (*.xlsx)','*.xlsx'),('Excel 97-2003 (*.xls)','*.xls')])
    if not path: return
    try:
        if path.lower().endswith('.xlsx'):
            from openpyxl import Workbook
            from openpyxl.styles import Font
            wb=Workbook(); ws=wb.active; ws.title=safe[:31]
            ws.append(cols)
            for cell in ws[1]: cell.font=Font(bold=True)
            for r in rows: ws.append(list(r))
            for i,col in enumerate(cols,1):
                maxlen=len(str(col))
                for r in rows:
                    if i-1 < len(r): maxlen=max(maxlen,len(str(r[i-1] if r[i-1] is not None else '')))
                ws.column_dimensions[chr(64+i) if i<=26 else 'A'].width=min(45,max(12,maxlen+2))
            wb.save(path)
        else:
            import html
            table=['<html><head><meta charset="UTF-8"></head><body>',f'<h3>{html.escape(typ)}</h3>','<table border="1">','<tr>']
            table += [f'<th>{html.escape(str(c))}</th>' for c in cols] + ['</tr>']
            for r in rows:
                table.append('<tr>')
                table += [f'<td>{html.escape(str(v if v is not None else ""))}</td>' for v in r]
                table.append('</tr>')
            table += ['</table>','</body></html>']
            Path(path).write_text(''.join(table),encoding='utf-8')
        messagebox.showinfo('Excel Export',f'Report saved successfully:\n{path}')
    except Exception as ex:
        messagebox.showerror('Excel Export Error',str(ex))

f=ttk.Frame(nb); nb.add(f,text='Reports'); top=ttk.LabelFrame(f,text='Filters'); top.pack(fill='x',padx=8,pady=8)
# Report defaults: include existing transaction history instead of filtering to today only.
# This is read-only date discovery; it does not alter any inventory records.
def _initial_report_from_date():
    dates=[]
    for table in ('purchases','issues','opening_stock','wastage'):
        try:
            row=conn.execute(f"SELECT MIN(substr(dt,1,10)) FROM {table} WHERE COALESCE(dt,'')<>''").fetchone()
            if row and row[0]: dates.append(str(row[0]))
        except sqlite3.Error:
            pass
    return min(dates) if dates else today()
from_e=tk.StringVar(value=_initial_report_from_date()); to_e=tk.StringVar(value=today()); dept_e=tk.StringVar(value='ALL'); cat_e=tk.StringVar(value='ALL'); vendor_e=tk.StringVar(value='ALL')
for j,(lab,var) in enumerate([('From (YYYY-MM-DD)',from_e),('To (YYYY-MM-DD)',to_e)]): ttk.Label(top,text=lab).grid(row=0,column=j*2,padx=5,pady=5); ttk.Entry(top,textvariable=var,width=15).grid(row=0,column=j*2+1,padx=5,pady=5)
reports_box=ttk.Frame(f); reports_box.pack(fill='both',expand=True,padx=8,pady=5)
report_type=tk.StringVar(value='Dispatch Register')
types=['Dispatch Register','Vehicle-wise Dispatch','Profit & Loss','Item-wise Report','Item-wise Department Consumption','Item Ledger (Item-wise)','Department Stock Balance','Department-wise Stock Out','Daily Department-wise Issues','Department-wise Cash Purchase','Category-wise Purchase','Vendor-wise Purchase','Current Stock','Purchase Report','Category-wise Stock','GST Report','Vendor Ledger (Monthly)']
type_cb=ttk.Combobox(top,textvariable=report_type,values=types,state='readonly',width=30,height=14); type_cb.grid(row=0,column=4,padx=8)
for j,(lab,var,vals) in enumerate([('Department',dept_e,[]),('Category',cat_e,[]),('Vendor',vendor_e,[])]):
    ttk.Label(top,text=lab).grid(row=1,column=j*2,padx=5,pady=5); ttk.Combobox(top,textvariable=var,values=['ALL']+vals,state='readonly',width=18).grid(row=1,column=j*2+1,padx=5,pady=5)
# rebuild filter combo references
filter_combos=[]
for child in top.winfo_children():
    if isinstance(child,ttk.Combobox) and child is not type_cb: filter_combos.append(child)
# V5: Item filter (type or pick an item) for Item-wise Summary / Item Ledger
item_e=tk.StringVar(value='ALL')
ttk.Label(top,text='Item').grid(row=1,column=6,padx=5,pady=5)
invoice_e=tk.StringVar(value='ALL')
ttk.Label(top,text='Invoice / Dispatch / Vehicle').grid(row=0,column=6,padx=5,pady=5)
invoice_cb=ttk.Combobox(top,textvariable=invoice_e,values=['ALL'],width=26,height=15); invoice_cb.grid(row=0,column=7,padx=5,pady=5)
item_all=['ALL']
item_cb=ttk.Combobox(top,textvariable=item_e,values=['ALL'],width=26,height=15); item_cb.grid(row=1,column=7,padx=5,pady=5)
def _item_typeahead(event=None):
    if event is not None and event.keysym in ('Return','Up','Down','Tab','Escape','Left','Right','Shift_L','Shift_R'): return
    t=item_e.get().strip().upper()
    item_cb['values']=[x for x in item_all if t in x.upper()] if t and t!='ALL' else item_all
item_cb.bind('<KeyRelease>',_item_typeahead)

def fill_filters():
    vals=[['ALL']+[r[0] for r in conn.execute('SELECT name FROM departments ORDER BY name')],['ALL']+[r[0] for r in conn.execute('SELECT name FROM categories WHERE UPPER(TRIM(name))<>\'UNCATEGORIZED\' ORDER BY name')],['ALL']+[r[0] for r in conn.execute('SELECT name FROM suppliers ORDER BY name')]]
    for cb,v in zip(filter_combos,vals): cb['values']=v
    try: item_all[:]=['ALL']+[r[0] for r in conn.execute('SELECT name FROM items ORDER BY name')]; item_cb['values']=item_all
    except Exception: pass
def _fill_invoices():
    """Invoice list = invoices bought in the chosen date range (and vendor)."""
    try:
        v=str(vendor_e.get()).strip(); q="SELECT invoice,MAX(dt) FROM purchases WHERE substr(dt,1,10) BETWEEN ? AND ? AND COALESCE(invoice,'')<>''"; a=[from_e.get(),to_e.get()]
        if v and v.upper()!='ALL': q+=' AND supplier=?'; a.append(v)
        q+=' GROUP BY invoice ORDER BY MAX(dt) DESC LIMIT 800'
        invoice_cb['values']=['ALL']+[r[0] for r in conn.execute(q,a).fetchall()]
    except Exception: pass
fill_filters()
for _fcb in filter_combos: _fcb.bind('<<ComboboxSelected>>',lambda e:show_report())
invoice_cb.bind('<<ComboboxSelected>>',lambda e:show_report()); invoice_cb.bind('<Return>',lambda e:show_report())
item_cb.bind('<<ComboboxSelected>>',lambda e:show_report()); item_cb.bind('<Return>',lambda e:show_report())

def _rpt_norm(x): return str(x or '').strip().upper()
def _rpt_pick(var):
    v=_rpt_norm(var.get()); return '' if v in ('','ALL') else v
def _rpt_purchase_extra(use_dept=True):
    # extra SQL for Category / Department filters on the purchases table (case + space insensitive)
    sql=''; args=[]
    c=_rpt_pick(cat_e); d=_rpt_pick(dept_e)
    if c: sql+=" AND UPPER(TRIM(COALESCE(category,'')))=?"; args.append(c)
    if use_dept and d: sql+=" AND UPPER(TRIM(COALESCE(purchase_department,'')))=?"; args.append(d)
    it=_rpt_item()
    if it: sql+=" AND INSTR(UPPER(COALESCE(item,'')),?)>0"; args.append(it)
    iv=_rpt_invoice()
    if iv: sql+=" AND INSTR(UPPER(COALESCE(invoice,'')),?)>0"; args.append(iv)
    return sql,tuple(args)
def _rpt_invoice():
    v=str(invoice_e.get() or '').strip()
    return '' if v.upper() in ('','ALL') else v.upper()

def _rpt_item():
    v=str(item_e.get() or '').strip()
    return '' if v.upper() in ('','ALL') else v.upper()

def _item_events(item):
    """READ-ONLY. Every stock movement of one item, using the SAME baseline rules as stock_numbers().
    Tuple: (date, order, id, type, ref, party, entered_qty, entered_unit, conversion, base_signed, amount, note)"""
    info=item_info(item); baseu=(info[2] if info else '') or ''
    base_dt,open_cut,purch_cut,issue_cut,waste_cut=_baseline_meta(item)
    osql="SELECT id,COALESCE(substr(dt,1,10),''),qty,COALESCE(pack_qty,1),COALESCE(pack_capacity_uom,''),COALESCE(NULLIF(uom,''),unit),COALESCE(pack_size,''),COALESCE(rate,0) FROM opening_stock WHERE item=?"
    psql="SELECT id,COALESCE(substr(dt,1,10),''),qty,COALESCE(pack_qty,1),COALESCE(pack_capacity_uom,''),COALESCE(NULLIF(uom,''),''),COALESCE(pack_size,''),COALESCE(rate,0),COALESCE(gst,0),COALESCE(supplier,''),COALESCE(invoice,''),COALESCE(grn_no,'') FROM purchases WHERE item=?"
    isql="SELECT id,COALESCE(substr(dt,1,10),''),COALESCE(department,''),COALESCE(issue_no,''),qty,COALESCE(NULLIF(issue_uom,''),unit),COALESCE(issue_qty_base,0),COALESCE(issue_cost,0),COALESCE(note,'') FROM issues WHERE item=?"
    wsql="SELECT id,COALESCE(substr(dt,1,10),''),qty,unit,COALESCE(reason,''),COALESCE(amount,0) FROM wastage WHERE item=?"
    op=(item,); pp=(item,); ip=(item,); wp=(item,)
    if base_dt and open_cut: osql+=" AND id>?"; op=(item,open_cut); psql+=" AND id>?"; pp=(item,purch_cut)
    elif base_dt: osql+=" AND dt>=?"; op=(item,base_dt); psql+=" AND dt>?"; pp=(item,base_dt)
    if base_dt and issue_cut: isql+=" AND id>?"; ip=(item,issue_cut); wsql+=" AND id>?"; wp=(item,waste_cut)
    elif base_dt: isql+=" AND dt>?"; ip=(item,base_dt); wsql+=" AND dt>?"; wp=(item,base_dt)
    ev=[]
    def _unit(pack,u): return (str(pack).upper() if str(pack or '').strip() and str(pack).strip().upper()!='LOOSE' else str(u or '').upper())
    def _conv(pack,pq,cu,u): return (f'1 {str(pack).upper()} = {float(pq or 1):g} {str(cu or u or "").upper()}' if str(pack or '').strip() and str(pack).strip().upper()!='LOOSE' else '')
    for rid,d,q,pq,cu,u,pk,rt in conn.execute(osql,op):
        b=pack_to_base_qty(q,pq,cu or u,baseu or u)
        ev.append((d,0,rid,'OPENING STOCK',f'OS-{rid}','',float(q or 0),_unit(pk,u),_conv(pk,pq,cu,u),b,round(float(q or 0)*float(rt or 0),2),''))
    for rid,d,q,pq,cu,u,pk,rt,gs,sup,inv,grn in conn.execute(psql,pp):
        b=pack_to_base_qty(q,pq,cu or u,baseu or u)
        try: amt=round(purchase_invoice_amount(q,pq,u,rt,pk,gs),2)
        except Exception: amt=0.0
        ev.append((d,1,rid,'PURCHASE',(grn or '')+(' / ' if grn and inv else '')+(f'Inv {inv}' if inv else ''),sup,float(q or 0),_unit(pk,u),_conv(pk,pq,cu,u),b,amt,''))
    for rid,d,dep,ino,q,iu,ib,ic,nt in conn.execute(isql,ip):
        ev.append((d,2,rid,'ISSUE',ino or f'ID {rid}',dep,float(q or 0),str(iu or '').upper(),'',-float(ib or 0),round(float(ic or 0),2),nt))
    for rid,d,q,u,rs,am in conn.execute(wsql,wp):
        try: b=qty_to_base(item,float(q or 0),u)
        except Exception: b=float(q or 0)
        ev.append((d,3,rid,'WASTAGE',f'W-{rid}','',float(q or 0),str(u or '').upper(),'',-b,round(float(am or 0),2),rs))
    ev.sort(key=lambda e:(e[0],e[1],e[2]))
    return ev

def _rpt_item_summary(d_from,d_to,cat,one):
    """Item-wise Report for a date range. Returns (cols,rows,summary)."""
    cols=['Item','Category','Base UOM','Opening Qty','Purchased Qty','Purchase Amount','Issued Qty','Issue Amount','Wasted Qty','Closing Qty','Current Stock Value','Issued To (Department-wise)','Consumed in Sales (Qty)']
    rows=[]; tpa=tia=tv_=0.0
    q="SELECT name,COALESCE(category,''),COALESCE(NULLIF(uom,''),unit) FROM items WHERE (?='' OR UPPER(TRIM(COALESCE(category,'')))=?) AND (?='' OR INSTR(UPPER(name),?)>0) ORDER BY category,name"
    for item,ct,bu in conn.execute(q,(cat,cat,one,one)).fetchall():
        op=pu=pa=iq=ia=wq=close=0.0; deps={}
        for e in _item_events(item):
            d,_o,_i,typ_,_r,_p,_eq,_eu,_cv,b,amt,_n=e
            if d<=d_to: close+=b
            if typ_=='OPENING STOCK':
                if d<=d_to: op+=b
            elif d<d_from: op+=b
            elif d<=d_to:
                if typ_=='PURCHASE': pu+=b; pa+=amt
                elif typ_=='ISSUE':
                    iq+=-b; ia+=amt; k=(_p or '-'); deps[k]=deps.get(k,0.0)-b
                elif typ_=='WASTAGE': wq+=-b
        try: cons=float(conn.execute("SELECT COALESCE(SUM(sa.qty_base),0) FROM sales_allocations sa JOIN sales s ON s.id=sa.sale_id WHERE sa.item=? AND substr(s.dt,1,10) BETWEEN ? AND ?",(item,d_from,d_to)).fetchone()[0] or 0)
        except Exception: cons=0.0
        if all(abs(x)<1e-9 for x in (op,pu,iq,wq,close,pa,ia,cons)): continue
        try: val=float(current_stock_value(item) or 0)
        except Exception: val=0.0
        dep_txt=' | '.join(f'{k} {round(v,3):g}' for k,v in sorted(deps.items(),key=lambda kv:-kv[1]) if abs(v)>1e-9)
        rows.append((item,ct,bu,round(op,3),round(pu,3),round(pa,2),round(iq,3),round(ia,2),round(wq,3),round(close,3),round(val,2),dep_txt,round(cons,3)))
        tpa+=pa; tia+=ia; tv_+=val
    if rows: rows.append(('GRAND TOTAL',f'{len(rows)} items','','','',round(tpa,2),'',round(tia,2),'','',round(tv_,2),'',''))
    summary=f'Item-wise Report {d_from} to {d_to}  |  {max(len(rows)-1,0)} items  |  Purchases: \u20b9{tpa:,.2f}  |  Issues: \u20b9{tia:,.2f}  |  Current Stock Value: \u20b9{tv_:,.2f}'
    return cols,rows,summary

def _rpt_item_dept_consumption(d_from,d_to,cat,one,dept):
    """Per ITEM and per DEPARTMENT: how much was issued from store, how much was consumed by sales (recipes), what is left."""
    cols=['Item','Category','Base UOM','Department','Issued Qty (from Store)','Issue Value','Consumed Qty (Sales)','Consumption Value','Balance in Department']
    dq=" AND UPPER(TRIM(department))=?" if dept else ''; da=(dept,) if dept else ()
    iss={}; con={}; bal={}
    for it,dp,q,v in conn.execute("SELECT item,department,COALESCE(SUM(issue_qty_base),0),COALESCE(SUM(issue_cost),0) FROM issues WHERE substr(dt,1,10) BETWEEN ? AND ?"+dq+" GROUP BY item,department",(d_from,d_to)+da).fetchall():
        iss[(it,dp)]=(float(q or 0),float(v or 0))
    try:
        for it,dp,q,v in conn.execute("SELECT sa.item,s.department,COALESCE(SUM(sa.qty_base),0),COALESCE(SUM(sa.cost),0) FROM sales_allocations sa JOIN sales s ON s.id=sa.sale_id WHERE substr(s.dt,1,10) BETWEEN ? AND ?"+dq.replace('department','s.department')+" GROUP BY sa.item,s.department",(d_from,d_to)+da).fetchall():
            con[(it,dp)]=(float(q or 0),float(v or 0))
    except Exception: pass
    try:
        for it,dp,q in conn.execute("SELECT item,department,COALESCE(SUM(remaining_base),0) FROM department_stock_lots WHERE 1=1"+dq+" GROUP BY item,department",da).fetchall():
            bal[(it,dp)]=float(q or 0)
    except Exception: pass
    meta={n:(c,u) for n,c,u in conn.execute("SELECT name,COALESCE(category,''),COALESCE(NULLIF(uom,''),unit) FROM items").fetchall()}
    keys=set(iss)|set(con)|set(bal)
    keys=[k for k in keys if (not cat or str(meta.get(k[0],('',''))[0]).strip().upper()==cat) and (not one or one in str(k[0]).upper()) and (abs(iss.get(k,(0,0))[0])>1e-9 or abs(con.get(k,(0,0))[0])>1e-9 or abs(bal.get(k,0))>1e-9)]
    keys.sort(key=lambda k:(str(k[0]).upper(),str(k[1]).upper()))
    rows=[]; gi=gc=0.0; cur=None; sub=[0.0,0.0,0.0,0.0,0.0]
    def flush():
        if cur is not None and sub_n[0]>1:
            rows.append((cur,'','','ALL DEPARTMENTS',round(sub[0],3),round(sub[1],2),round(sub[2],3),round(sub[3],2),round(sub[4],3)))
    sub_n=[0]
    for k in keys:
        it,dp=k
        if it!=cur:
            flush(); cur=it; sub=[0.0]*5; sub_n[0]=0
        iq,iv=iss.get(k,(0.0,0.0)); cq,cv=con.get(k,(0.0,0.0)); bq=bal.get(k,0.0)
        c,u=meta.get(it,('',''))
        rows.append((it,c,u,dp,round(iq,3),round(iv,2),round(cq,3),round(cv,2),round(bq,3)))
        sub[0]+=iq; sub[1]+=iv; sub[2]+=cq; sub[3]+=cv; sub[4]+=bq; sub_n[0]+=1; gi+=iv; gc+=cv
    flush()
    if rows: rows.append(('GRAND TOTAL','','','',  '',round(gi,2),'',round(gc,2),''))
    summary=f'Item-wise Department Consumption {d_from} to {d_to}  |  Issued to departments: \u20b9{gi:,.2f}  |  Consumed by sales: \u20b9{gc:,.2f}'
    return cols,rows,summary

def _rpt_dept_stock_balance(cat,one,dept):
    """Stock lying in each department (kitchen/bar...) = issued from store but not yet consumed by sales."""
    cols=['Department','Item','Category','Base UOM','Balance Qty','Balance Value']
    dq=" AND UPPER(TRIM(l.department))=?" if dept else ''; da=(dept,) if dept else ()
    rows=[]; tv_=0.0
    q=("SELECT l.department,l.item,COALESCE(i.category,''),COALESCE(NULLIF(i.uom,''),i.unit),COALESCE(SUM(l.remaining_base),0),COALESCE(SUM(l.remaining_base*l.rate),0) "
       "FROM department_stock_lots l LEFT JOIN items i ON i.name=l.item WHERE l.remaining_base>0.000001"+dq+" GROUP BY l.department,l.item ORDER BY l.department,l.item")
    for dp,it,ct,u,qty,val in conn.execute(q,da).fetchall():
        if cat and str(ct).strip().upper()!=cat: continue
        if one and one not in str(it).upper(): continue
        rows.append((dp,it,ct,u,round(float(qty or 0),3),round(float(val or 0),2))); tv_+=float(val or 0)
    if rows: rows.append(('GRAND TOTAL',f'{len(rows)} lines','','','',round(tv_,2)))
    return cols,rows,f'Department Stock Balance  |  {max(len(rows)-1,0)} lines  |  Value: \u20b9{tv_:,.2f}'

def _rpt_pnl(d_from,d_to,dept):
    """Profit & Loss for a period (optionally one department)."""
    cols=['Particulars','Amount (\u20b9)','% of Sales']
    dq=" AND UPPER(TRIM(department))=?" if dept else ''; da=(dept,) if dept else ()
    srows=conn.execute("SELECT department,COALESCE(SUM(qty),0),COALESCE(SUM(total_sales),0),COALESCE(SUM(total_cost),0) FROM sales WHERE substr(dt,1,10) BETWEEN ? AND ?"+dq+" GROUP BY department ORDER BY department",(d_from,d_to)+da).fetchall()
    ts=sum(float(r[2] or 0) for r in srows); tc=sum(float(r[3] or 0) for r in srows)
    waste=0.0
    if not dept:
        try: waste=float(conn.execute("SELECT COALESCE(SUM(amount),0) FROM wastage WHERE substr(dt,1,10) BETWEEN ? AND ?",(d_from,d_to)).fetchone()[0] or 0)
        except Exception: waste=0.0
    try: erows=conn.execute("SELECT COALESCE(NULLIF(TRIM(category),''),'OTHER'),COALESCE(SUM(amount),0) FROM expenses WHERE substr(dt,1,10) BETWEEN ? AND ?"+dq+" GROUP BY 1 ORDER BY 2 DESC",(d_from,d_to)+da).fetchall()
    except Exception: erows=[]
    te=sum(float(r[1] or 0) for r in erows)
    gp=ts-tc; net=gp-waste-te
    def pc(x): return (f'{x/ts*100:.1f}%' if ts else '')
    rows=[('SALES','','')]
    for dp,q,sv,cv in srows: rows.append((f'   {dp}  ({float(q):g} items sold)',round(float(sv or 0),2),pc(float(sv or 0))))
    if not srows: rows.append(('   (no sales entered in this period - use Sales Entry)',0.0,''))
    rows.append(('TOTAL SALES',round(ts,2),pc(ts)))
    rows+= [('',' ',''),('COST OF GOODS SOLD  (raw material consumed by sales, as per recipes)','',''),('   Material cost of sales',round(tc,2),pc(tc)),
            ('GROSS PROFIT',round(gp,2),pc(gp)),('',' ','')]
    rows.append(('OTHER COSTS','',''))
    if not dept: rows.append(('   Wastage (store)',round(waste,2),pc(waste)))
    rows.append(('EXPENSES','',''))
    for cg,am in erows: rows.append((f'   {cg}',round(float(am or 0),2),pc(float(am or 0))))
    if not erows: rows.append(('   (no expenses entered - use Expenses tab)',0.0,''))
    rows.append(('TOTAL EXPENSES',round(te,2),pc(te)))
    rows.append(('',' ',''))
    rows.append(('GRAND TOTAL: NET PROFIT / (LOSS)',round(net,2),pc(net)))
    # memo: stock-based cross check
    try: issued=float(conn.execute("SELECT COALESCE(SUM(issue_cost),0) FROM issues WHERE substr(dt,1,10) BETWEEN ? AND ?"+dq,(d_from,d_to)+da).fetchone()[0] or 0)
    except Exception: issued=0.0
    rows+= [('',' ',''),('MEMO (for checking)','',''),('   Raw material issued to departments (store stock out)',round(issued,2),pc(issued)),
            ('   Raw material consumed by sales (recipes)',round(tc,2),pc(tc)),
            ('   Issued but not consumed by sales (lying in kitchen / sales not entered)',round(issued-tc,2),pc(issued-tc)),
            ('   Food cost % of sales',(f'{tc/ts*100:.1f}%' if ts else ''),'')]
    if not dept:
        pt=pg=0.0
        try:
            for q_,cap,u,r,g,p in conn.execute("SELECT qty,pack_qty,uom,rate,gst,pack_size FROM purchases WHERE substr(dt,1,10) BETWEEN ? AND ?",(d_from,d_to)).fetchall():
                v=purchase_total_amount(q_,cap,u,r,p); pt+=v; pg+=v*float(g or 0)/100
        except Exception: pass
        rows+= [('   Purchases in period (before GST)',round(pt,2),pc(pt)),('   GST on purchases',round(pg,2),pc(pg))]
    summary=f'GRAND TOTAL - Profit & Loss {d_from} to {d_to}'+(f' ({dept})' if dept else '')+f'  |  Sales \u20b9{ts:,.2f}  |  Gross Profit \u20b9{gp:,.2f}  |  Net Profit \u20b9{net:,.2f}'
    return cols,rows,summary

def _rpt_item_ledger(d_from,d_to,item_name):
    """Item Ledger: every opening / purchase / issue / wastage entry of ONE item with running balance."""
    cols=['Date','Type','Ref No','Party / Department','Entered Qty','Entered Unit','Conversion','Qty In','Qty Out','Balance','Base UOM','Amount','Note']
    if not item_name:
        return cols,[('Select an ITEM in the Item box above',)+('',)*(len(cols)-1)],'Item Ledger - choose an item'
    r=conn.execute("SELECT name,COALESCE(NULLIF(uom,''),unit) FROM items WHERE UPPER(TRIM(name))=? LIMIT 1",(item_name,)).fetchone()
    if not r:
        _m=conn.execute("SELECT name,COALESCE(NULLIF(uom,''),unit) FROM items WHERE INSTR(UPPER(name),?)>0 ORDER BY name",(item_name,)).fetchall()
        if len(_m)==1: r=_m[0]
        elif len(_m)>1: return cols,[(f'{len(_m)} items match "{item_name}" - pick ONE from the Item list: '+', '.join(x[0] for x in _m[:8])+(' ...' if len(_m)>8 else ''),)+('',)*(len(cols)-1)],'Item Ledger - choose one item'
    if not r: return cols,[(f'Item not found: {item_name}',)+('',)*(len(cols)-1)],'Item Ledger - item not found'
    item,bu=r[0],r[1] or ''
    ev=_item_events(item)
    bal=sum(e[9] for e in ev if e[0]<d_from)
    start=bal; rows=[('',f'OPENING BALANCE ({d_from})','','','','','','','',round(bal,3),bu,'','')]
    tin=tout=0.0
    for d,_o,_i,typ_,ref,party,eq,eu,cv,b,amt,nt in ev:
        if d<d_from or d>d_to: continue
        bal+=b
        if b>=0: tin+=b
        else: tout+=-b
        rows.append((d,typ_,ref,party,eq,eu,cv,(round(b,3) if b>=0 else ''),(round(-b,3) if b<0 else ''),round(bal,3),bu,amt,nt))
    rows.append(('GRAND TOTAL','CLOSING BALANCE','','','','','',round(tin,3),round(tout,3),round(bal,3),bu,'',''))
    summary=f'GRAND TOTAL - {item}  |  Opening {start:,.2f} + In {tin:,.2f} - Out {tout:,.2f} = Closing {bal:,.2f} {bu}'
    return cols,rows,summary

def _rpt_dispatch_register(d_from,d_to,store,q):
    """One row per dispatch (challan): date, time, store, vehicle, driver, items, value, received status."""
    cols=['Dispatch No','Date','Time','Dispatch To (Store)','Vehicle No','Driver','Driver Phone','Items','Value','Status','Received At','Received By','Remarks']
    sql=("SELECT d.dispatch_no,substr(d.dt,1,10),d.dispatch_time,d.store,d.vehicle_no,d.driver,d.driver_phone,"
         "(SELECT COUNT(*) FROM issues i WHERE i.issue_no=d.dispatch_no),(SELECT COALESCE(SUM(issue_cost),0) FROM issues i WHERE i.issue_no=d.dispatch_no),"
         "d.status,d.received_at,d.received_by,d.remarks FROM dispatches d WHERE substr(d.dt,1,10) BETWEEN ? AND ?"); a=[d_from,d_to]
    if store: sql+=" AND UPPER(TRIM(d.store))=?"; a.append(store)
    if q: sql+=" AND (INSTR(UPPER(d.dispatch_no),?)>0 OR INSTR(UPPER(COALESCE(d.vehicle_no,'')),?)>0 OR INSTR(UPPER(COALESCE(d.driver,'')),?)>0)"; a+=[q,q,q]
    sql+=" ORDER BY d.dt DESC,d.dispatch_time DESC,d.id DESC"
    rows=[]; n=items=0; val=0.0; pend=0
    for r in conn.execute(sql,a).fetchall():
        rows.append((r[0],r[1],r[2],r[3],r[4],r[5],r[6],r[7],round(float(r[8] or 0),2),r[9],r[10],r[11],r[12])); n+=1; items+=int(r[7] or 0); val+=float(r[8] or 0); pend+=(1 if r[9]!='RECEIVED' else 0)
    if rows: rows.append(('GRAND TOTAL',f'{n} dispatches','','','','','',items,round(val,2),f'{pend} pending','','',''))
    return cols,rows,f'GRAND TOTAL - Dispatch Register {d_from} to {d_to}  |  {n} dispatches  |  {items} item lines  |  Value \u20b9{val:,.2f}  |  Not yet received: {pend}'

def _rpt_vehicle_dispatch(d_from,d_to,store,q):
    """Vehicle-wise: how many trips, which stores, total value."""
    cols=['Vehicle No','Trips (dispatches)','Stores Served','Item Lines','Total Value','Driver (last)','Last Dispatch']
    sql=("SELECT COALESCE(NULLIF(TRIM(d.vehicle_no),''),'(no vehicle)'),COUNT(*),COUNT(DISTINCT d.store),"
         "SUM((SELECT COUNT(*) FROM issues i WHERE i.issue_no=d.dispatch_no)),SUM((SELECT COALESCE(SUM(issue_cost),0) FROM issues i WHERE i.issue_no=d.dispatch_no)),"
         "MAX(COALESCE(d.driver,'')),MAX(substr(d.dt,1,10)||' '||COALESCE(d.dispatch_time,'')) FROM dispatches d WHERE substr(d.dt,1,10) BETWEEN ? AND ?"); a=[d_from,d_to]
    if store: sql+=" AND UPPER(TRIM(d.store))=?"; a.append(store)
    if q: sql+=" AND (INSTR(UPPER(d.dispatch_no),?)>0 OR INSTR(UPPER(COALESCE(d.vehicle_no,'')),?)>0 OR INSTR(UPPER(COALESCE(d.driver,'')),?)>0)"; a+=[q,q,q]
    sql+=" GROUP BY 1 ORDER BY 2 DESC,1"
    rows=[]; t=ln=0; v=0.0
    for r in conn.execute(sql,a).fetchall():
        rows.append((r[0],r[1],r[2],int(r[3] or 0),round(float(r[4] or 0),2),r[5],r[6])); t+=r[1]; ln+=int(r[3] or 0); v+=float(r[4] or 0)
    if rows: rows.append(('GRAND TOTAL',t,'',ln,round(v,2),'',''))
    return cols,rows,f'GRAND TOTAL - Vehicle-wise Dispatch {d_from} to {d_to}  |  {len(rows)-1 if rows else 0} vehicles  |  {t} trips  |  Value \u20b9{v:,.2f}'

def clear_report():
    for x in reports_box.winfo_children(): x.destroy()
def _show_report_impl():
    if not parse_date(from_e.get()) or not parse_date(to_e.get()): return messagebox.showerror('Error','Use date format YYYY-MM-DD')
    clear_report(); typ=report_type.get(); cols=[]; rows=[]; _my_sum=''
    if typ in ('Department-wise Stock Out','Daily Department-wise Issues'):
        cols=['Date','Department','Item','Issue Qty','Issue UOM','Base Qty','Base UOM','Pack Type','Pack Cap.','FIFO Price','Avg Rate','Total Amount','Note']; q="SELECT id,substr(dt,1,10),department,item,qty,issue_uom,COALESCE(issue_qty_base,0),COALESCE(NULLIF(uom,''),unit),pack_size,pack_qty,price_breakup,avg_rate,issue_cost,note FROM issues WHERE substr(dt,1,10) BETWEEN ? AND ?"; args=[from_e.get(),to_e.get()]
        if dept_e.get()!='ALL': q+=' AND department=?'; args.append(dept_e.get())
        if _rpt_pick(cat_e): q+=" AND item IN (SELECT name FROM items WHERE UPPER(TRIM(COALESCE(category,'')))=?)"; args.append(_rpt_pick(cat_e))
        if _rpt_item(): q+=" AND INSTR(UPPER(COALESCE(item,'')),?)>0"; args.append(_rpt_item())
        q+=' ORDER BY substr(dt,1,10),department,item'; raw_issue_rows=conn.execute(q,args).fetchall()
        # Run FIFO repair before presenting costs, then display issue amount GST-inclusive
        # so the Stock Out report agrees with the dashboard's issue-value total.
        # (FIFO repair now runs once BEFORE the report, only when data changed - see _ensure_fifo_fresh)
        rows=[]
        for rr in raw_issue_rows:
            iid=rr[0]
            current=conn.execute("SELECT COALESCE(price_breakup,''),COALESCE(avg_rate,0),COALESCE(issue_cost,0),COALESCE(issue_qty_base,0) FROM issues WHERE id=?",(iid,)).fetchone()
            amount=dashboard_issue_amount(iid) if 'dashboard_issue_amount' in globals() else float((current[2] if current else 0) or 0)
            rows.append((rr[1],rr[2],rr[3],rr[4],rr[5],current[3] if current else rr[6],rr[7],rr[8],rr[9],current[0] if current else rr[10],current[1] if current else rr[11],amount,rr[13]))
        if rows:
            total_qty=sum(float(r[3] or 0) for r in rows)
            total_amount=sum(float(r[11] or 0) for r in rows)
        else:
            total_qty=total_amount=0
    elif typ=='Department-wise Cash Purchase':
        cols=['Date','Department','Vendor','Invoice','Item','Purchase Type','Qty (Packs)','Pack Capacity','Base UOM','Rate','GST %','Taxable Value','GST Value','Total']
        pr=conn.execute("SELECT substr(dt,1,10),COALESCE(NULLIF(TRIM(purchase_department),''),'UNASSIGNED'),supplier,invoice,item,purchase_type,qty,pack_qty,uom,rate,gst,pack_size FROM purchases WHERE substr(dt,1,10) BETWEEN ? AND ? AND UPPER(COALESCE(purchase_type,'CREDIT'))='CASH' AND UPPER(COALESCE(direct_issue,'NO'))='YES'"+_rpt_purchase_extra(False)[0]+" ORDER BY dt, purchase_department, supplier, invoice, item",(from_e.get(),to_e.get())+_rpt_purchase_extra(False)[1]).fetchall()
        if dept_e.get()!='ALL': pr=[r for r in pr if r[1]==dept_e.get()]
        if vendor_e.get()!='ALL': pr=[r for r in pr if r[2]==vendor_e.get()]
        rows=[]
        for d,dep,vn,inv,it,pt,q,cap,u,r,g,p in pr:
            val=purchase_invoice_amount(q,cap,u,r,p,g); taxable=purchase_total_amount(q,cap,u,r,p); gstv=taxable*float(g or 0)/100
            rows.append((d,dep,vn,inv,it,pt,q,cap,u,r,g,taxable,gstv,val))
    elif typ=='Category-wise Purchase':
        cols=['Date','Category','Item','Qty (Packs)','Pack Capacity','Base UOM','Purchase Value','GST','Total']; _xs,_xa=_rpt_purchase_extra();
        pr=conn.execute("SELECT substr(dt,1,10),category,item,qty,pack_qty,uom,rate,gst,pack_size FROM purchases WHERE substr(dt,1,10) BETWEEN ? AND ? AND (?='ALL' OR supplier=?)"+_xs+" ORDER BY dt,category,item",(from_e.get(),to_e.get(),vendor_e.get(),vendor_e.get())+_xa).fetchall()
        agg={}
        for d,cg,it,q,cap,u,r,g,p in pr:
            key=(d,cg,it,cap,u); val=purchase_total_amount(q,cap,u,r,p); agg[key]=[agg.get(key,[0,0,0])[0]+float(q or 0),agg.get(key,[0,0,0])[1]+val,agg.get(key,[0,0,0])[2]+val*float(g or 0)/100]
        rows=[k[:3]+(v[0],)+k[3:5]+(v[1],v[2],v[1]+v[2]) for k,v in sorted(agg.items())]
    elif typ=='Vendor-wise Purchase':
        cols=['Date','Vendor','Item','Category','Qty (Packs)','Pack Capacity','Base UOM','Purchase Value','GST','Total'];
        _xs,_xa=_rpt_purchase_extra(); pr=conn.execute("SELECT substr(dt,1,10),supplier,item,category,qty,pack_qty,uom,rate,gst,pack_size FROM purchases WHERE substr(dt,1,10) BETWEEN ? AND ?"+_xs+" ORDER BY dt,supplier,item",(from_e.get(),to_e.get())+_xa).fetchall()
        if vendor_e.get()!='ALL': pr=[r for r in pr if r[1]==vendor_e.get()]
        agg={}
        for d,vn,it,cg,q,cap,u,r,g,p in pr:
            key=(d,vn,it,cg,cap,u); val=purchase_total_amount(q,cap,u,r,p); a=agg.setdefault(key,[0,0,0]); a[0]+=float(q or 0); a[1]+=val; a[2]+=val*float(g or 0)/100
        rows=[k[:4]+(v[0],)+k[4:6]+(v[1],v[2],v[1]+v[2]) for k,v in sorted(agg.items())]
    elif typ=='Vendor Ledger (Monthly)':
        cols=['Month','Vendor','Opening Balance (carried)','Credit Purchases','Cash Purchases','Total Purchases (Credit+Cash)','Payments Made (against credit)','Total Paid (Cash+Payments)','Pending (Closing Balance)','Total Pending (till today)']
        rows=vendor_ledger_rows(from_e.get()[:7],to_e.get()[:7],None if vendor_e.get()=='ALL' else vendor_e.get())
    elif typ=='Purchase Report':
        cols=['Date','Vendor','Invoice','Item','Category','Qty (Packs)','Pack Capacity','Base UOM','Rate','GST %','GST Value','Total'];
        _xs,_xa=_rpt_purchase_extra(); pr=conn.execute("SELECT substr(dt,1,10),supplier,invoice,item,category,qty,pack_qty,uom,rate,gst,pack_size FROM purchases WHERE substr(dt,1,10) BETWEEN ? AND ?"+_xs+" ORDER BY dt DESC,id DESC",(from_e.get(),to_e.get())+_xa).fetchall()
        if vendor_e.get()!='ALL': pr=[r for r in pr if r[1]==vendor_e.get()]
        rows=[]
        for d,vn,inv,it,cg,q,cap,u,r,g,p in pr:
            val=purchase_total_amount(q,cap,u,r,p); gstv=val*float(g or 0)/100
            rows.append((d,vn,inv,it,cg,q,cap,u,r,g,gstv,val+gstv))
    elif typ=='Current Stock':
        cols=['Item','Brand','Category','Purchase UOM','Conversion Qty','Stock UOM','Opening','Purchased','Issued','Wasted','Closing Stock','Stock Value','Min Stock','Next Expiry','Status']
        for item,brand,cat,pack_type,pack_size,unit,mn in conn.execute("SELECT name,COALESCE(brand,''),COALESCE(category,''),COALESCE(pack_size,''),CASE WHEN COALESCE(pack_qty,0)<=0 THEN '' ELSE pack_qty END,COALESCE(NULLIF(uom,''),unit),COALESCE(min_stock,0) FROM items WHERE (?='' OR UPPER(TRIM(COALESCE(category,'')))=?) AND (?='' OR INSTR(UPPER(name),?)>0) ORDER BY name",(_rpt_pick(cat_e),_rpt_pick(cat_e),_rpt_item(),_rpt_item())):
            op,pu,isq,wa,cur=stock_numbers(item); exp=expiry_for_item(item)
            status=[]
            if exp and exp < today(): status.append('EXPIRED')
            if cur<=mn: status.append('LOW STOCK')
            elif isq==0: status.append('NO ISSUE')
            elif isq >= max(1,(op+pu)*0.5): status.append('HIGH ISSUE')
            rows.append((item,brand,cat,pack_type,pack_size,unit,op,pu,isq,wa,cur,current_stock_value(item),mn,exp,', '.join(status) if status else 'OK'))
    elif typ=='Category-wise Stock':
        cols=['Category','Item','Pack Size','UOM','Current Stock']
        for cat,item,pack,unit in conn.execute("SELECT category,name,pack_size,COALESCE(NULLIF(uom,''),unit) FROM items WHERE (?='' OR UPPER(TRIM(COALESCE(category,'')))=?) AND (?='' OR INSTR(UPPER(name),?)>0) ORDER BY category,name",(_rpt_pick(cat_e),_rpt_pick(cat_e),_rpt_item(),_rpt_item())):
            op,pu,isq,wa,cur=stock_numbers(item); rows.append((cat,item,pack,unit,cur))
    elif typ=='GST Report':
        cols=['Date','Vendor','Item','Category','Taxable Value','GST %','GST Value','Total'];
        _xs,_xa=_rpt_purchase_extra(); pr=conn.execute("SELECT substr(dt,1,10),supplier,item,category,qty,pack_qty,uom,rate,gst,pack_size FROM purchases WHERE substr(dt,1,10) BETWEEN ? AND ?"+_xs+" ORDER BY dt DESC,id DESC",(from_e.get(),to_e.get())+_xa).fetchall()
        if vendor_e.get()!='ALL': pr=[r for r in pr if r[1]==vendor_e.get()]
        rows=[]
        for d,vn,it,cg,q,cap,u,r,g,p in pr:
            val=purchase_total_amount(q,cap,u,r,p); gstv=val*float(g or 0)/100; rows.append((d,vn,it,cg,val,g,gstv,val+gstv))
    elif typ=='Item-wise Report':
        cols,rows,_my_sum=_rpt_item_summary(from_e.get(),to_e.get(),_rpt_pick(cat_e),_rpt_item())
    elif typ=='Item Ledger (Item-wise)':
        cols,rows,_my_sum=_rpt_item_ledger(from_e.get(),to_e.get(),_rpt_item())
    elif typ=='Item-wise Department Consumption':
        cols,rows,_my_sum=_rpt_item_dept_consumption(from_e.get(),to_e.get(),_rpt_pick(cat_e),_rpt_item(),_rpt_pick(dept_e))
    elif typ=='Department Stock Balance':
        cols,rows,_my_sum=_rpt_dept_stock_balance(_rpt_pick(cat_e),_rpt_item(),_rpt_pick(dept_e))
    elif typ=='Dispatch Register':
        cols,rows,_my_sum=_rpt_dispatch_register(from_e.get(),to_e.get(),_rpt_pick(dept_e),_rpt_invoice())
    elif typ=='Vehicle-wise Dispatch':
        cols,rows,_my_sum=_rpt_vehicle_dispatch(from_e.get(),to_e.get(),_rpt_pick(dept_e),_rpt_invoice())
    elif typ=='Profit & Loss':
        cols,rows,_my_sum=_rpt_pnl(from_e.get(),to_e.get(),_rpt_pick(dept_e))
    _vt_summary=''
    if typ in ('Vendor-wise Purchase','Purchase Report') and rows:
        _vsel=vendor_e.get(); _vlabel=_vsel if _vsel!='ALL' else 'ALL VENDORS'
        _fx=(f' | CATEGORY: {cat_e.get()}' if _rpt_pick(cat_e) else '')+(f' | DEPARTMENT: {dept_e.get()}' if _rpt_pick(dept_e) else '')
        _fxi=(f' | INVOICE: {invoice_e.get()}' if _rpt_invoice() else '')
        if typ=='Vendor-wise Purchase': _gi,_ti,_pi=8,9,7
        else: _gi,_ti,_pi=10,11,None
        _sum_pv=sum(float(r[_pi] or 0) for r in rows) if _pi is not None else 0.0
        _sum_gst=sum(float(r[_gi] or 0) for r in rows); _sum_tot=sum(float(r[_ti] or 0) for r in rows)
        _iv=_rpt_invoice()
        _grp=conn.execute("SELECT DISTINCT supplier,invoice,dt FROM purchases WHERE substr(dt,1,10) BETWEEN ? AND ? AND (?='ALL' OR supplier=?)"+(" AND INSTR(UPPER(COALESCE(invoice,'')),?)>0" if _iv else ''),(from_e.get(),to_e.get(),_vsel,_vsel)+((_iv,) if _iv else ())).fetchall()
        _inv_total=sum(purchase_invoice_total_for(_s,_i,_d) for _s,_i,_d in _grp)
        _blank=['']*len(cols); _blank[0]='GRAND TOTAL'; _blank[1]=_vlabel
        if _pi is not None: _blank[_pi]=round(_sum_pv,2)
        _blank[_gi]=round(_sum_gst,2); _blank[_ti]=round(_sum_tot,2)
        rows.append(tuple(_blank))
        _vt_summary=f'GRAND TOTAL ({_vlabel}){_fx}{_fxi}  |  {len(rows)-1} lines  |  Items Total (incl. GST): \u20b9{_sum_tot:,.2f}'+('' if _fx else f'  |  INVOICE GRAND TOTAL (after discount / transport / round-off): \u20b9{_inv_total:,.2f}')
    if _my_sum: _vt_summary=_my_sum
    last_report_data['type']=typ; last_report_data['cols']=cols; last_report_data['rows']=rows
    tv=ttk.Treeview(reports_box,columns=list(range(len(cols))),show='headings')
    for i,c in enumerate(cols): tv.heading(i,text=c); tv.column(i,width=max(90,min(170,120)))
    tv.pack(fill='both',expand=True)
    tv.tag_configure('total',font=('Segoe UI',10,'bold'),background='#dbeafe')
    for r in rows: tv.insert('','end',values=r,tags=(('total',) if str(r[0]).startswith('GRAND TOTAL') else ()))
    if typ in ('Department-wise Stock Out','Daily Department-wise Issues'):
        _dsel=dept_e.get(); _dlabel=_dsel if _dsel!='ALL' else 'ALL DEPARTMENTS'
        _tot_row=('GRAND TOTAL', _dlabel, '', total_qty, '', '', '', '', '', '', '', round(total_amount,2), '')
        tv.insert('','end',values=_tot_row,tags=('total',))
        rows.append(_tot_row)   # also goes into the Excel download
        summary=f'GRAND TOTAL ({_dlabel})  |  {len(rows)-1} stock-out lines  |  Stock Out Qty: {total_qty:g}  |  TOTAL AMOUNT: ₹{total_amount:,.2f}'
    elif _vt_summary:
        summary=_vt_summary
    elif typ=='Current Stock':
        total_stock_value=sum(float(r[11] or 0) for r in rows)
        summary=f'{typ} — {len(rows)} rows | Total All Stock Value: ₹{total_stock_value:,.2f}'
    elif typ=='Vendor Ledger (Monthly)':
        _tr=[r for r in rows if r[1]=='TOTAL']
        summary=f'{typ} — {len(rows)-len(_tr)} rows'+(f' | Credit: ₹{_tr[0][3]:,.2f} | Cash: ₹{_tr[0][4]:,.2f} | Total Purchases: ₹{_tr[0][5]:,.2f} | Payments: ₹{_tr[0][6]:,.2f}' if _tr else '')
    else:
        summary=f'{typ} — {len(rows)} rows'
    tk.Label(reports_box,text=summary,font=('Segoe UI',11,'bold'),fg=('#0f766e' if 'GRAND TOTAL' in summary else 'black'),anchor='w').pack(anchor='w',padx=12,pady=4,before=tv)
def show_report(*_a):
    _fill_invoices()
    _ensure_fifo_fresh()
    with _FastRead():
        return _show_report_impl()


type_cb.bind('<<ComboboxSelected>>',lambda e:show_report()); ttk.Button(top,text='SHOW REPORT',command=show_report).grid(row=2,column=0,padx=8,pady=6,sticky='w'); ttk.Button(top,text='DOWNLOAD / PRINT',command=report_download_menu).grid(row=2,column=1,padx=8,pady=6,sticky='w'); ttk.Button(top,text='REFRESH FILTERS',command=fill_filters).grid(row=2,column=2,padx=8,pady=6,sticky='w')
show_report()

# ---------------- Reports -> WhatsApp (manual button + daily schedule) ----------------
def wa_make_report_file(typ,cols,rows,rng):
    safe=''.join(ch if ch.isalnum() or ch in (' ','_','-') else '_' for ch in typ).strip().replace(' ','_') or 'Report'
    tag=re.sub(r'[^0-9A-Za-z]+','_',rng).strip('_')
    try:
        from openpyxl import Workbook
        from openpyxl.styles import Font
        from openpyxl.utils import get_column_letter
        wb=Workbook(); ws=wb.active; ws.title=safe[:31]; ws.append(list(cols))
        for cell in ws[1]: cell.font=Font(bold=True)
        for r in rows: ws.append(['' if v is None else v for v in r])
        for i,c in enumerate(cols,1):
            m=len(str(c))
            for r in rows[:300]:
                if i-1<len(r): m=max(m,len(str(r[i-1] if r[i-1] is not None else '')))
            ws.column_dimensions[get_column_letter(i)].width=min(45,max(12,m+2))
        bio=io.BytesIO(); wb.save(bio)
        return f'{safe}_{tag}.xlsx',bio.getvalue(),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    except ImportError:
        return f'{safe}_{tag}.pdf',wa.make_table_pdf(typ,rng,list(cols),[tuple(r) for r in rows]),'application/pdf'
def wa_send_report_job(cfg,numbers,typ,rng,fname,data,mime,quiet):
    def work():
        res=[]; mid=None
        for n in numbers:
            try:
                _,mid=wa.send_document_template(cfg,n,cfg.get('report_template'),fname,data,mime,[typ,rng],media_id=mid); res.append((n,''))
            except Exception as ex: res.append((n,str(ex)))
        return res
    def done(kind,val):
        if kind!='ok': val=[('all',val)]
        bad=[(n,e) for n,e in val if e]; ok=len(val)-len(bad)
        wa_log(f'REPORT {typ} ({rng}): sent {ok}, failed {len(bad)} {bad}')
        if not quiet:
            if bad: messagebox.showerror('WhatsApp report',f'Sent to {ok} number(s), failed for {len(bad)}:\n\n'+'\n'.join(f'{n}: {e}' for n,e in bad[:3]))
            else: messagebox.showinfo('WhatsApp report',f'{typ} sent to {ok} number(s).')
    wa_run_async(work,done)
def report_send_whatsapp():
    cfg=wa_load()
    if wa is None: return messagebox.showwarning('WhatsApp',wa_not_ready_msg())
    manual=not wa_ready(cfg)
    cols=last_report_data.get('cols') or []; rows=last_report_data.get('rows') or []; typ=last_report_data.get('type') or report_type.get()
    if not cols: return messagebox.showwarning('WhatsApp','Please click SHOW REPORT first.')
    numbers=wa.split_numbers(cfg.get('mgmt_numbers',''),cfg.get('default_cc','91'))
    if not numbers: return messagebox.showwarning('WhatsApp','No management numbers saved. Add them in WHATSAPP SETUP.')
    rng=f'{from_e.get()} to {to_e.get()}'
    fname,data,mime=wa_make_report_file(typ,cols,rows,rng)
    if manual:
        for n in numbers:
            if not wa_manual_flow(n,f'{typ} ({rng}) attached.',fname,data,'+'+n): break
        return
    if not messagebox.askyesno('WhatsApp',f'Send "{typ}" to {len(numbers)} number(s) on WhatsApp?'): return
    wa_send_report_job(cfg,numbers,typ,rng,fname,data,mime,False)
def wa_split_emails(t): return [x.strip() for x in re.split(r'[,;\s]+',str(t or '')) if '@' in x]
def wa_email_ready(cfg): return bool(cfg.get('email_enabled')) and bool(str(cfg.get('smtp_user','')).strip()) and bool(str(cfg.get('smtp_pass','')).strip()) and bool(wa_split_emails(cfg.get('owner_emails','')))
def wa_send_email(cfg,subject,body,attachments,force=False):
    import smtplib, ssl
    from email.message import EmailMessage
    to=wa_split_emails(cfg.get('owner_emails',''))
    if not to: raise RuntimeError('No owner email saved in WHATSAPP SETUP.')
    if not str(cfg.get('smtp_user','')).strip() or not str(cfg.get('smtp_pass','')).strip(): raise RuntimeError('Sender Gmail and Gmail App Password are required.')
    m=EmailMessage(); m['From']=cfg['smtp_user'].strip(); m['To']=', '.join(to); m['Subject']=subject; m.set_content(body)
    for fname,data,mime in attachments:
        mt,st=mime.split('/',1); m.add_attachment(data,maintype=mt,subtype=st,filename=fname)
    try:
        with smtplib.SMTP(cfg.get('smtp_host') or 'smtp.gmail.com',int(cfg.get('smtp_port') or 587),timeout=60) as sv:
            sv.starttls(context=ssl.create_default_context()); sv.login(cfg['smtp_user'].strip(),cfg['smtp_pass'].strip()); sv.send_message(m)
    except smtplib.SMTPAuthenticationError: raise RuntimeError('Gmail rejected the login. Use a Gmail APP PASSWORD (not the normal password): Google Account > Security > 2-Step Verification > App passwords.')
    except OSError as ex: raise RuntimeError('Internet / email server problem: '+str(ex))
    return True
def wa_collect_reports(cfg):
    yday=(datetime.now()-timedelta(days=1)).strftime('%Y-%m-%d')
    saved=(from_e.get(),to_e.get(),report_type.get(),dept_e.get(),cat_e.get(),vendor_e.get()); out=[]
    dept_e.set('ALL'); cat_e.set('ALL'); vendor_e.set('ALL'); _saved_item=item_e.get(); item_e.set('ALL'); _saved_inv=invoice_e.get(); invoice_e.set('ALL')
    try:
        for typ in cfg.get('schedule_reports',[]):
            if typ not in types: continue
            if typ in ('Current Stock','Category-wise Stock'): f_=t_=today(); rng='as on '+today()
            elif typ=='Vendor Ledger (Monthly)': f_=yday[:8]+'01'; t_=yday; rng=yday[:7]
            else: f_=t_=yday; rng=yday
            try: last_report_data['cols']=[]; last_report_data['rows']=[]; from_e.set(f_); to_e.set(t_); report_type.set(typ); show_report()
            except Exception as ex: wa_log(f'SCHEDULE {typ} failed: {ex}'); continue
            cols=list(last_report_data.get('cols') or []); rows=[tuple(r) for r in (last_report_data.get('rows') or [])]
            if not cols or not rows: wa_log(f'SCHEDULE {typ}: no data for {rng}, skipped'); continue
            out.append((typ,rng,cols,rows))
    finally:
        from_e.set(saved[0]); to_e.set(saved[1]); report_type.set(saved[2]); dept_e.set(saved[3]); cat_e.set(saved[4]); vendor_e.set(saved[5]); item_e.set(_saved_item); invoice_e.set(_saved_inv)
        try: show_report()
        except Exception: pass
    return out
def wa_combined_workbook(jobs,label):
    """ONE Excel file, one sheet per report (easy to forward / open on a phone)."""
    from openpyxl import Workbook
    from openpyxl.styles import Font
    wb=Workbook(); first=True
    for typ,rng,cols,rows in jobs:
        ws=wb.active if first else wb.create_sheet(); first=False
        ws.title=re.sub(r'[\\/*?:\[\]]','_',typ)[:31]
        ws.append([f'{typ}  ({rng})']); ws['A1'].font=Font(bold=True,size=12); ws.append([]); ws.append(list(cols))
        for cell in ws[3]: cell.font=Font(bold=True)
        for r in rows: ws.append(['' if v is None else v for v in r])
        for i,c in enumerate(cols,1):
            from openpyxl.utils import get_column_letter
            m=len(str(c))
            for r in rows[:300]:
                if i-1<len(r): m=max(m,len(str(r[i-1] if r[i-1] is not None else '')))
            ws.column_dimensions[get_column_letter(i)].width=min(45,max(12,m+2))
    bio=io.BytesIO(); wb.save(bio)
    return f'Daily_Reports_{label}.xlsx',bio.getvalue(),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
def wa_run_scheduled(cfg):
    jobs=wa_collect_reports(cfg)
    if not jobs: return wa_log('SCHEDULE: no report had data, nothing sent')
    numbers=wa.split_numbers(cfg.get('mgmt_numbers',''),cfg.get('default_cc','91')); label=datetime.now().strftime('%Y-%m-%d')
    names=', '.join(j[0] for j in jobs)
    if wa_ready(cfg) and numbers:                      # official API (fully automatic WhatsApp)
        for typ,rng,cols,rows in jobs:
            fname,data,mime=wa_make_report_file(typ,cols,rows,rng); wa_send_report_job(cfg,numbers,typ,rng,fname,data,mime,True)
    try: fname,data,mime=wa_combined_workbook(jobs,label)
    except Exception as ex: return wa_log('SCHEDULE: could not build Excel: '+str(ex))
    if wa_email_ready(cfg):                            # free, fully automatic
        def work(): return wa_send_email(cfg,f'Daily reports {label}',f'Attached: {names}\n\nSent automatically by the Inventory software.',[(fname,data,mime)])
        wa_run_async(work,lambda k,v: wa_log('EMAIL '+('sent to '+cfg.get('owner_emails','') if k=='ok' else 'FAILED: '+str(v))))
    if not wa_ready(cfg) and numbers:                  # free WhatsApp: needs one Ctrl+V + Enter per owner
        if messagebox.askyesno('Daily reports',f'Daily reports are ready ({names}).\nSend them on WhatsApp to {len(numbers)} number(s) now?'):
            for n in numbers:
                if not wa_manual_flow(n,f'Daily reports {label} attached.',fname,data,'+'+n): break
def wa_schedule_tick():
    try:
        cfg=wa_load()
        if cfg.get('schedule_enabled') and cfg.get('last_schedule_date')!=today() and datetime.now().strftime('%H:%M')>=cfg.get('schedule_time','09:00'):
            cfg['last_schedule_date']=today(); wa_save(cfg); wa_log('SCHEDULE started'); wa_run_scheduled(cfg)
    except Exception as ex: wa_log('SCHEDULE error: '+str(ex))
    root.after(60000,wa_schedule_tick)
def report_send_email():
    cfg=wa_load()
    cols=last_report_data.get('cols') or []; rows=last_report_data.get('rows') or []; typ=last_report_data.get('type') or report_type.get()
    if not cols: return messagebox.showwarning('Email','Please click SHOW REPORT first.')
    if not wa_email_ready(cfg): return messagebox.showwarning('Email','Email is not set up. Click WHATSAPP SETUP: Gmail address, App Password, owner email, tick the Email box, SAVE.')
    rng=f'{from_e.get()} to {to_e.get()}'; fname,data,mime=wa_make_report_file(typ,cols,rows,rng)
    if not messagebox.askyesno('Email',f'Email "{typ}" to {cfg.get("owner_emails")}?'): return
    def done(k,v): messagebox.showinfo('Email','Report emailed.') if k=='ok' else messagebox.showerror('Email',str(v))
    wa_run_async(lambda: wa_send_email(cfg,f'{typ} ({rng})','Report attached.',[(fname,data,mime)]),done)
ttk.Button(top,text='SEND ON WHATSAPP',command=report_send_whatsapp).grid(row=2,column=3,padx=8,pady=6,sticky='w')
ttk.Button(top,text='WHATSAPP SETUP',command=wa_setup_dialog).grid(row=2,column=4,padx=8,pady=6,sticky='w')
ttk.Button(top,text='EMAIL REPORT',command=report_send_email).grid(row=2,column=5,padx=8,pady=6,sticky='w')
root.after(8000,wa_schedule_tick)

# ---------------- PUBLISH TO PHONE (view-only web page served by inventory_server.py) ----------------
PHONE_SETS=[('Current Stock','now'),('Purchase Report','last 7 days'),('Department-wise Stock Out','last 7 days'),
            ('Vendor-wise Purchase','this month'),('Purchase Report','this month'),('Department-wise Stock Out','this month'),('Vendor Ledger (Monthly)','this month')]
def phone_publish(quiet=True):
    if SESSION.get('role') in ('VIEWER','VIEW_ALL'):
        if not quiet: messagebox.showwarning('Phone','A view-only login cannot publish. Use the Admin / Manager login.')
        return
    tdy=today(); saved=(from_e.get(),to_e.get(),report_type.get(),dept_e.get(),cat_e.get(),vendor_e.get()); n=0
    dept_e.set('ALL'); cat_e.set('ALL'); vendor_e.set('ALL'); _saved_item=item_e.get(); item_e.set('ALL'); _saved_inv=invoice_e.get(); invoice_e.set('ALL')
    failed=[]
    try:
        for typ,label in PHONE_SETS:
            try:
                if typ not in types: continue
                if label=='now': f_=t_=tdy; rng='as on '+tdy
                elif label=='last 7 days': f_=(datetime.now()-timedelta(days=6)).strftime('%Y-%m-%d'); t_=tdy; rng=f'{f_} to {t_}'
                else: f_=tdy[:8]+'01'; t_=tdy; rng=f'{f_} to {t_}'
                last_report_data['cols']=[]; last_report_data['rows']=[]
                from_e.set(f_); to_e.set(t_); report_type.set(typ); show_report()
                cols=list(last_report_data.get('cols') or []); rows=[list(r) for r in (last_report_data.get('rows') or [])]
                if not cols: failed.append(typ+' | '+label+': empty'); continue
                conn.execute('INSERT OR REPLACE INTO mobile_reports(name,rng,updated,cols,rows) VALUES(?,?,?,?,?)',(f'{typ} | {label}',rng,_now_s(),json.dumps(cols,default=str),json.dumps(rows,default=str))); conn.commit(); n+=1
            except Exception as ex:
                failed.append(f'{typ} | {label}: {ex}'); wa_log(f'PHONE {typ} | {label} failed: {ex}')
        conn.commit()
        if not quiet: messagebox.showinfo('Phone',f'{n} reports published.'+(('\n\nSkipped:\n'+'\n'.join(failed[:5])) if failed else '')+'\nOpen the phone page and refresh.')
    except Exception as ex:
        try: conn.rollback()
        except Exception: pass
        wa_log('PHONE publish failed: '+str(ex))
        if not quiet: messagebox.showerror('Phone','Could not publish: '+str(ex))
    finally:
        from_e.set(saved[0]); to_e.set(saved[1]); report_type.set(saved[2]); dept_e.set(saved[3]); cat_e.set(saved[4]); vendor_e.set(saved[5]); item_e.set(_saved_item); invoice_e.set(_saved_inv)
        try: show_report()
        except Exception: pass
def phone_auto_tick():
    try:
        cfg=wa_load(); mins=int(cfg.get('phone_auto_minutes',15) or 0)
        cur=nb.tab(nb.select(),'text') if nb.select() else ''
        if mins>0 and cur!='Reports' and SESSION.get('role') in ('ADMIN','MANAGER','STORE','ACCOUNTS'): phone_publish(True)
    except Exception as ex: wa_log('PHONE auto error: '+str(ex))
    try: mins=max(0,int(wa_load().get('phone_auto_minutes',15) or 0))
    except Exception: mins=60
    root.after((max(mins,5)*60000) if mins else 600000,phone_auto_tick)
ttk.Button(top,text='PUBLISH TO PHONE',command=lambda: phone_publish(False)).grid(row=2,column=6,padx=8,pady=6,sticky='w')
root.after(25000,phone_auto_tick)



# Current stock quick tab
f=ttk.Frame(nb); nb.add(f,text='Current Stock')
# Excel-style multi-selection: normal click = one row, Shift+Click = range, Ctrl+Click = individual rows.
# Make selected rows highly visible even when stock-status tags (yellow/red/orange) are applied.
try:
    style=ttk.Style(root)
    style.map('CurrentStock.Treeview',
              background=[('selected','#1f6feb')],
              foreground=[('selected','white')])
except Exception:
    pass
# Current Stock search controls
search_bar=ttk.Frame(f)
search_bar.pack(side='top', fill='x', padx=8, pady=(6,0))
ttk.Label(search_bar,text='Search Item:').pack(side='left',padx=(4,6))
current_stock_search=ttk.Entry(search_bar,width=28)
current_stock_search.pack(side='left',padx=(0,6))
def run_current_stock_search(event=None):
    stock()
def clear_current_stock_search():
    current_stock_search.delete(0,'end')
    stock()
ttk.Button(search_bar,text='SEARCH',command=run_current_stock_search).pack(side='left',padx=(0,6))
ttk.Button(search_bar,text='CLEAR SEARCH',command=clear_current_stock_search).pack(side='left')
ttk.Button(search_bar,text='EDIT SELECTED CATEGORY',command=lambda: edit_category_for_item((stv.item(stv.selection()[0],'values')[0] if stv.selection() else ''))).pack(side='left',padx=(8,0))
current_stock_search.bind('<Return>',run_current_stock_search)
# V5: "Stock as on date" - pick any past date to see opening / purchased / issued / closing stock up to that date
stock_asof_var=tk.StringVar(value=today())
ttk.Label(search_bar,text='     Stock as on date:',font=('Segoe UI',9,'bold')).pack(side='left',padx=(14,4))
stock_asof_entry=ttk.Entry(search_bar,textvariable=stock_asof_var,width=12); stock_asof_entry.pack(side='left')
def _asof_shift(days):
    try: d=datetime.strptime(stock_asof_var.get().strip() or today(),'%Y-%m-%d')
    except Exception: d=datetime.now()
    stock_asof_var.set((d+timedelta(days=days)).strftime('%Y-%m-%d')); stock()
ttk.Button(search_bar,text='<',width=3,command=lambda:_asof_shift(-1)).pack(side='left',padx=(4,0))
ttk.Button(search_bar,text='>',width=3,command=lambda:_asof_shift(1)).pack(side='left')
ttk.Button(search_bar,text='SHOW',command=lambda:stock()).pack(side='left',padx=(4,0))
ttk.Button(search_bar,text='TODAY',command=lambda:(stock_asof_var.set(today()),stock())).pack(side='left',padx=(4,0))
stock_asof_lbl=ttk.Label(search_bar,text='',font=('Segoe UI',9,'bold')); stock_asof_lbl.pack(side='left',padx=10)
stock_asof_entry.bind('<Return>',lambda e:stock())
stv=ttk.Treeview(f,columns=('item','brand','category','pack_type','pack_size','stock_uom','opening','purchased','issued','wasted','current','closing_packs','rate','value','min','expiry','status','opening_dt','last_purchase','last_issue'),show='headings',height=22,selectmode='extended',takefocus=True,style='CurrentStock.Treeview')
for i,h in enumerate(['Item','Brand','Category','Purchase UOM','Conversion Qty','Stock UOM','Opening (Stock UOM)','Purchased (Stock UOM)','Issued (Stock UOM)','Wasted (Stock UOM)','Closing (Stock UOM)','Closing (Purchase UOM)','Rate / Purchase UOM','Stock Value','Min Stock','Next Expiry','Status','Opening Date','Last Purchase Date','Last Issue Date']):
    stv.heading(stv['columns'][i],text=h); stv.column(stv['columns'][i],width=(92 if i>=17 else 108))
stv['displaycolumns']=('item','brand','category','opening_dt','last_purchase','last_issue','pack_type','pack_size','stock_uom','opening','purchased','issued','wasted','current','closing_packs','rate','value','min','expiry','status')
stv.tag_configure('low')
stv.tag_configure('noissue')
stv.tag_configure('highissue')
stv.tag_configure('expired')
stv.pack(fill='both',expand=True,padx=8,pady=8)
ttk.Label(f,text='Selection: Click = one item | Shift+Click = range | Ctrl+Click = individual items | Then DELETE SELECTED OPENING STOCK',font=('Segoe UI',9,'bold')).pack(anchor='w',padx=12,pady=(0,4))
blink_state=[False]
def current_stock_rate_per_pack(item):
    """Return the weighted current rate per purchase pack.

    Only explicit FIFO-lot rates are used. If any remaining stock lot has no
    rate, return None so the UI can show RATE MISSING instead of inventing a rate.
    """
    lots=fifo_lots(item)
    tx=[]
    base_dt,open_cut,purch_cut,issue_cut,waste_cut=_baseline_meta(item)
    iq="SELECT id,dt,issue_qty_base FROM issues WHERE item=?"
    ip=(item,)
    wq="SELECT id,dt,qty,unit FROM wastage WHERE item=?"
    wp=(item,)
    if base_dt and issue_cut:
        iq += " AND id>?"; ip=(item,issue_cut)
        wq += " AND id>?"; wp=(item,waste_cut)
    elif base_dt:
        iq += " AND dt>?"; ip=(item,base_dt)
        wq += " AND dt>?"; wp=(item,base_dt)
    for iid,dt,bqty in conn.execute(iq+" ORDER BY dt,id",ip):
        tx.append((str(dt),0,int(iid),float(bqty or 0)))
    for wid,dt,wv,wu in conn.execute(wq+" ORDER BY dt,id",wp):
        tx.append((str(dt),1,int(wid),qty_to_base(item,float(wv or 0),wu)))
    tx.sort(key=lambda x:(x[0],x[1],x[2]))
    for dt,typ,tid,need in tx:
        for lot in _fifo_order(lots,dt):
            if need<=1e-9: break
            take=min(need,lot['left']); lot['left']-=take; need-=take
    remaining=[lot for lot in lots if float(lot.get('left') or 0)>1e-9]
    if not remaining:
        return 0.0
    # If at least one current lot has a valid rate, show the weighted rate
    # from the rated stock.  Ignore zero-rate lots for the displayed rate;
    # they remain zero-value and can still be corrected manually.
    rated=[lot for lot in remaining if float(lot.get('rate') or 0)>0]
    if not rated:
        return None
    base_total=sum(float(lot['left']) for lot in rated)
    value=sum(float(lot['left'])*float(lot['rate']) for lot in rated)
    info=item_info(item); cap=float(info[1] or 1) if info else 1.0
    # A blank/zero Excel PACK means one stock unit per record (e.g. PKT/PKT, BOX/BOX).
    # Treat it as 1 for rate display instead of incorrectly reporting RATE MISSING.
    if cap<=0: cap=1.0
    packs=base_total/cap
    return value/packs if packs>1e-9 else None

def _asof_numbers(item,asof):
    """Opening / Purchased / Issued / Wasted / Closing of one item up to (and including) the date `asof`."""
    op=pu=iss=wa=0.0
    for d,_o,_i,typ_,_r,_p,_eq,_eu,_cv,b,amt,_n in _item_events(item):
        if d>asof: continue
        if typ_=='OPENING STOCK': op+=b
        elif typ_=='PURCHASE': pu+=b
        elif typ_=='ISSUE': iss+=-b
        elif typ_=='WASTAGE': wa+=-b
    return op,pu,iss,wa,op+pu-iss-wa

@_fast_read
def stock():
    stv.delete(*stv.get_children()); total_value=0.0; _bad=[]
    search_text=current_stock_search.get().strip().casefold() if 'current_stock_search' in globals() else ''
    _asof=''
    try: _v=stock_asof_var.get().strip() if 'stock_asof_var' in globals() else ''
    except Exception: _v=''
    if _v and _v!=today():
        if parse_date(_v): _asof=norm_date(_v)
        else:
            messagebox.showwarning('Stock as on date','Date must be YYYY-MM-DD. Showing today\'s stock instead.')
            try: stock_asof_var.set(today())
            except Exception: pass
    if _asof>=today(): _asof=''
    # V5: last opening / purchase / issue date per item (3 queries only)
    def _dmap(tbl):
        try: return {r[0]:(r[1] or '') for r in conn.execute(f"SELECT item,MAX(substr(dt,1,10)) FROM {tbl} "+("WHERE substr(dt,1,10)<=? " if _asof else "")+"GROUP BY item",((_asof,) if _asof else ())).fetchall()}
        except Exception: return {}
    _od=_dmap('opening_stock'); _lp=_dmap('purchases'); _li=_dmap('issues')
    _rows=conn.execute("SELECT name,COALESCE(brand,''),COALESCE(category,''),COALESCE(pack_size,''),CASE WHEN COALESCE(pack_qty,0)<=0 THEN '' ELSE pack_qty END,COALESCE(pack_capacity_uom,''),COALESCE(NULLIF(uom,''),unit),COALESCE(min_stock,0) FROM items ORDER BY name").fetchall()
    for item,brand,cat,pack_type,pack_size,pack_uom,unit,mn in _rows:
        try:
            mn=float(mn or 0)   # V5: blank Min Stock must never crash the whole list
            # If Item Master has no brand, show any distinct transaction brands; otherwise keep the master brand.
            if not str(brand or '').strip():
                brs=[]
                for tbl in ('opening_stock','purchases','issues'):
                    try:
                        brs += [str(r[0]).strip() for r in conn.execute(f"SELECT DISTINCT COALESCE(brand,'') FROM {tbl} WHERE item=? AND COALESCE(brand,'')<>''",(item,)) if str(r[0]).strip()]
                    except Exception:
                        pass
                brand=', '.join(dict.fromkeys(brs))
            if search_text and search_text not in ' '.join(str(x or '') for x in (item,brand,cat,pack_type,pack_size,pack_uom,unit)).casefold():
                continue
            if _asof:
                # stock AS ON the chosen date: only entries dated on/before that date count
                op,pu,iss,wa,cur=_asof_numbers(item,_asof); exp=''
                if abs(op)+abs(pu)+abs(iss)+abs(wa)<1e-9: continue
                value=float(current_stock_value(item,_asof) or 0) if cur>0 else 0.0
                try: _pk=float(pack_size) if str(pack_size).strip() else 0.0
                except Exception: _pk=0.0
                _packs=(cur/_pk) if _pk>0 else cur
                rate_pack=(value/_packs) if (cur>0 and value>0 and _packs>0) else (0.0 if cur<=0 else None)
            else:
                op,pu,iss,wa,cur=stock_numbers(item); exp=expiry_for_item(item); rate_pack=current_stock_rate_per_pack(item)
                # If the visible rate is RATE MISSING, the value must also be zero.
                # Never display a value calculated from another/older lot rate.
                value=0.0 if (rate_pack is None and cur>0) else current_stock_value(item)
            total_value += value
            tags=[]; status=[]
            if cur>0 and rate_pack is None:
                status.append('RATE MISSING')
            if exp and exp < today(): status.append('EXPIRED'); tags.append('expired')
            if cur<=mn: status.append('LOW STOCK'); tags.append('low')
            elif iss==0: status.append('NO ISSUE'); tags.append('noissue')
            elif iss >= max(1,(op+pu)*0.5): status.append('HIGH ISSUE'); tags.append('highissue')
            rate_text='' if rate_pack is None and cur<=0 else ('RATE MISSING' if rate_pack is None else f'₹{rate_pack:,.2f}')
            stv.insert('','end',values=(item,brand,cat,pack_type,pack_size,unit,op,pu,iss,wa,cur,(f'{cur/float(pack_size):,.2f} {pack_type}' if str(pack_size).strip() and str(pack_type).strip() and float(pack_size)>0 else f'{cur:,.2f} {unit}'),rate_text,f'₹{value:,.2f}',mn,exp,', '.join(status) if status else 'OK',_od.get(item,''),_lp.get(item,''),_li.get(item,'')),tags=tuple(tags))
        except Exception as _ex:
            _bad.append(str(item)); print('Current Stock: skipped',item,'->',_ex)
    current_stock_total_lbl.config(text=(f'Total Stock Value as on {_asof}: ' if _asof else 'Total All Stock Value: ')+f'₹{total_value:,.2f}'+(f'   |   ⚠ {len(_bad)} item(s) skipped (bad data): '+', '.join(_bad[:4])+(' ...' if len(_bad)>4 else '') if _bad else ''))
    blink_low()
    try: stock_asof_lbl.config(text=(f'\u26a0 SHOWING STOCK AS ON {_asof} (not today)  -  press TODAY for current stock' if _asof else ''),foreground='#b91c1c')
    except Exception: pass
_blink_job=[None]
def blink_low():
    # V5: NO blinking any more. LOW STOCK rows stay a steady red (easy on the eyes) and no 600 ms timer runs.
    try:
        if _blink_job[0] is not None: root.after_cancel(_blink_job[0])
    except Exception: pass
    _blink_job[0]=None
    stv.tag_configure('low',background='#dc2626',foreground='white')
    stv.tag_configure('noissue',background='yellow',foreground='black')
    stv.tag_configure('highissue',background='orange',foreground='black')
    stv.tag_configure('expired',background='tomato',foreground='white')
current_stock_total_lbl=ttk.Label(f,text='Total All Stock Value: ₹0.00',font=('Segoe UI',10,'bold')); current_stock_total_lbl.pack(anchor='w',padx=12,pady=4)

@_needs_admin('Delete Opening Stock of selected items')
def delete_selected_opening_from_stock():
    sel=stv.selection()
    if not sel:
        return messagebox.showwarning('Current Stock','Select one or more items first. Use Ctrl/Shift to select multiple items.')
    items=[]
    for iid in sel:
        vals=stv.item(iid,'values')
        if vals:
            item=str(vals[0]).strip()
            if item and item not in items:
                items.append(item)
    if not items:
        return messagebox.showwarning('Current Stock','No valid items selected.')
    placeholders=','.join('?' for _ in items)
    counts=dict(conn.execute(f"SELECT item,COUNT(*) FROM opening_stock WHERE item IN ({placeholders}) GROUP BY item",tuple(items)).fetchall())
    existing=[item for item in items if counts.get(item,0)>0]
    missing=[item for item in items if counts.get(item,0)==0]
    if not existing:
        return messagebox.showinfo('Current Stock','No Opening Stock records exist for the selected items. Purchase records are not deleted here.')
    total=sum(counts[item] for item in existing)
    preview='\n'.join(f'• {item} ({counts[item]} record(s))' for item in existing[:20])
    if len(existing)>20: preview += f'\n• ... and {len(existing)-20} more item(s)'
    extra=f"\n\n{len(missing)} selected item(s) have no Opening Stock records and will be skipped." if missing else ''
    if not messagebox.askyesno('Delete Opening Stock', f"Delete {total} Opening Stock record(s) for {len(existing)} selected item(s)?\n\n{preview}{extra}\n\nThis will NOT delete Purchase, Stock Out, Wastage or Item Master data."):
        return
    conn.execute(f'DELETE FROM opening_stock WHERE item IN ({placeholders})',tuple(items))
    conn.commit(); _opening_changed(*items); refresh_opening(); stock(); show_report(); dashboard()

@_needs_admin('Change the opening stock RATE')
def set_selected_opening_rate():
    sel=stv.selection()
    if not sel:
        return messagebox.showwarning('Set Rate','Select an item first.')
    item=str(stv.item(sel[0],'values')[0]).strip()
    rows=conn.execute("SELECT COUNT(*) FROM opening_stock WHERE item=? AND COALESCE(rate,0)=0",(item,)).fetchone()[0]
    if not rows:
        return messagebox.showinfo('Set Rate','No zero-rate Opening Stock record found for this item.')
    from tkinter import simpledialog
    value=simpledialog.askfloat('Manual Rate',f'Enter Rate / Pack for {item}:',minvalue=0.0,parent=root)
    if value is None: return
    conn.execute("UPDATE opening_stock SET rate=? WHERE item=? AND COALESCE(rate,0)=0",(float(value),item)); conn.commit(); stock(); show_report(); dashboard()

@_needs_admin('Change an item rate in Current Stock')
def edit_rate_on_double_click(event):
    """Directly edit a missing Opening Stock rate by double-clicking its row."""
    row_id=stv.identify_row(event.y)
    if not row_id:
        return
    vals=stv.item(row_id,'values')
    if not vals:
        return
    # Column 13 is Rate / Pack, but allow double-click anywhere on the row
    # so it works reliably even when the user clicks the item/name area.
    rate_text=str(vals[12]).strip() if len(vals)>12 else ''
    if rate_text != 'RATE MISSING':
        return
    item=str(vals[0]).strip()
    if not item:
        return
    rows=conn.execute("SELECT COUNT(*) FROM opening_stock WHERE item=? AND COALESCE(rate,0)=0",(item,)).fetchone()[0]
    if not rows:
        return messagebox.showinfo('Manual Rate','No zero-rate Opening Stock record found for this item.')
    from tkinter import simpledialog
    value=simpledialog.askfloat('Manual Rate',f'Enter Rate / Pack for {item}:',minvalue=0.01,parent=root)
    if value is None:
        return
    conn.execute("UPDATE opening_stock SET rate=? WHERE item=? AND COALESCE(rate,0)=0",(float(value),item))
    conn.commit()
    stock(); show_report(); dashboard()

stv.bind('<Double-1>',edit_rate_on_double_click)
actions=ttk.Frame(f); actions.pack(pady=5)
ttk.Button(actions,text='REFRESH CURRENT STOCK',command=stock).pack(side='left',padx=4)
ttk.Button(actions,text='SET OPENING RATE',command=set_selected_opening_rate).pack(side='left',padx=4)
ttk.Button(actions,text='DELETE SELECTED OPENING STOCK',command=delete_selected_opening_from_stock,style='Delete.TButton').pack(side='left',padx=4)
stock()

# Vendor Payments
f=ttk.Frame(nb); nb.add(f,text='Vendor Payments')
form=ttk.Frame(f); form.pack(pady=12); pe={}
for i,(k,l) in enumerate([('dt','Payment Date (YYYY-MM-DD)'),('vendor','Vendor'),('amount','Payment Amount'),('reference','Reference'),('note','Note')]):
    ttk.Label(form,text=l).grid(row=i,column=0,padx=6,pady=4,sticky='e')
    e=ttk.Entry(form,width=36); e.grid(row=i,column=1,padx=6,pady=4); pe[k]=e
pe['dt'].insert(0,today())
pe['vendor']=ttk.Combobox(form,width=33,state='readonly'); pe['vendor'].grid(row=1,column=1,padx=6,pady=4)
def refresh_payment_vendors(): pe['vendor']['values']=[r[0] for r in conn.execute('SELECT name FROM suppliers ORDER BY name')]
def save_payment():
    vendor=pe['vendor'].get().strip()
    try: amt=float(pe['amount'].get() or 0)
    except: return messagebox.showerror('Payment','Payment Amount must be a number.')
    if not vendor or amt<=0:return messagebox.showerror('Payment','Select vendor and enter a valid amount.')
    out=vendor_outstanding(vendor)
    if amt>out+0.005:return messagebox.showerror('Payment',f'Payment cannot exceed outstanding ₹{out:,.2f}.')
    conn.execute("INSERT INTO vendor_transactions(dt,vendor,type,reference,amount,note) VALUES(?,?,?,?,?,?)",(pe['dt'].get().strip(),vendor,'PAYMENT',pe['reference'].get().strip(),amt,pe['note'].get().strip()))
    conn.commit(); messagebox.showinfo('Payment Saved',f'Payment ₹{amt:,.2f} saved. Outstanding: ₹{vendor_outstanding(vendor):,.2f}'); refresh_vendors(); dashboard(); pe['amount'].delete(0,'end'); pe['reference'].delete(0,'end'); pe['note'].delete(0,'end'); pay_vendor_summary()
ttk.Button(form,text='SAVE VENDOR PAYMENT',command=save_payment,style='Save.TButton').grid(row=5,column=1,pady=10)
# V5: select a vendor -> see that vendor's OUTSTANDING (opening + credit purchases - payments) and the credit invoices
pay_sum_lbl=tk.Label(f,text='Select a vendor to see the outstanding amount.',font=('Segoe UI',12,'bold'),fg='#555555',pady=4)
pay_sum_lbl.pack(fill='x')
def _vendor_outstanding_parts(name):
    r=conn.execute('SELECT COALESCE(opening_balance,0) FROM suppliers WHERE name=?',(name,)).fetchone()
    opening=float(r[0] or 0) if r else 0.0
    credit=0.0; invs=[]
    for vendor,invoice,dt,grn in conn.execute("SELECT supplier,invoice,dt,MAX(COALESCE(grn_no,'')) FROM purchases WHERE supplier=? AND UPPER(COALESCE(purchase_type,'CREDIT'))='CREDIT' GROUP BY supplier,invoice,dt ORDER BY dt DESC",(name,)).fetchall():
        amt=purchase_invoice_total_for(vendor,invoice,dt,'CREDIT'); credit+=amt; invs.append((str(dt)[:10],invoice,grn,amt))
    pay=float(conn.execute("SELECT COALESCE(SUM(amount),0) FROM vendor_transactions WHERE vendor=? AND type='PAYMENT'",(name,)).fetchone()[0] or 0)
    cash=0.0
    for vendor,invoice,dt in conn.execute("SELECT supplier,invoice,dt FROM purchases WHERE supplier=? AND UPPER(COALESCE(purchase_type,'CREDIT'))='CASH' GROUP BY supplier,invoice,dt",(name,)).fetchall(): cash+=purchase_invoice_total_for(vendor,invoice,dt,'CASH')
    _vendor_outstanding_parts.cash=cash
    return opening,credit,pay,opening+credit-pay,invs
@_fast_read
def pay_vendor_summary(*_):
    v=pe['vendor'].get().strip()
    pay_inv_tv.delete(*pay_inv_tv.get_children())
    if not v:
        pay_sum_lbl.config(text='Select a vendor to see the outstanding amount.',fg='#555555'); refresh_payments(); return
    op,cr,pa,out,invs=_vendor_outstanding_parts(v)
    pay_sum_lbl.config(text=f'{v}     Opening Balance \u20b9{op:,.2f}   +   Credit Purchases \u20b9{cr:,.2f}   -   Payments \u20b9{pa:,.2f}   =   PENDING \u20b9{out:,.2f}      (Cash purchases \u20b9{getattr(_vendor_outstanding_parts,"cash",0):,.2f} already paid - not pending)',fg=('#b91c1c' if out>0.005 else '#15803d'))
    for dt,inv,grn,amt in invs: pay_inv_tv.insert('','end',values=(dt,inv,grn,f'\u20b9{amt:,.2f}'))
    refresh_payments()
def pay_full_outstanding():
    v=pe['vendor'].get().strip()
    if not v: return messagebox.showwarning('Payment','Select a vendor first.')
    out=_vendor_outstanding_parts(v)[3]
    pe['amount'].delete(0,'end'); pe['amount'].insert(0,f'{max(out,0):.2f}')
pay_bar=ttk.Frame(f); pay_bar.pack(pady=(0,4))
ttk.Button(pay_bar,text='PAY FULL OUTSTANDING (fill amount)',command=pay_full_outstanding).pack(side='left',padx=4)
ttk.Button(pay_bar,text='SHOW ALL VENDORS',command=lambda:(pe['vendor'].set(''),pay_vendor_summary())).pack(side='left',padx=4)
pay_inv_lf=ttk.LabelFrame(f,text='Credit invoices of the selected vendor',padding=4); pay_inv_lf.pack(fill='x',padx=8,pady=2)
pay_inv_tv=ttk.Treeview(pay_inv_lf,columns=('date','invoice','grn','amount'),show='headings',height=5)
for k,l,w in [('date','Date',100),('invoice','Invoice',200),('grn','GRN',110),('amount','Invoice Amount (incl. GST)',170)]: pay_inv_tv.heading(k,text=l); pay_inv_tv.column(k,width=w)
pay_inv_tv.pack(fill='x')
pe['vendor'].bind('<<ComboboxSelected>>',pay_vendor_summary)
paytv=ttk.Treeview(f,columns=('id','date','vendor','type','reference','amount','note'),show='headings',height=18)
for k,l,w in [('id','ID',45),('date','Date',90),('vendor','Vendor',170),('type','Type',130),('reference','Reference',120),('amount','Amount',110),('note','Note',220)]: paytv.heading(k,text=l); paytv.column(k,width=w)
paytv.pack(fill='both',expand=True,padx=8,pady=5)
def refresh_payments():
    paytv.delete(*paytv.get_children())
    _pv=pe['vendor'].get().strip()
    for r in conn.execute("SELECT id,substr(dt,1,10),vendor,type,reference,amount,note FROM vendor_transactions WHERE type='PAYMENT'"+(" AND vendor=?" if _pv else "")+" ORDER BY id DESC",((_pv,) if _pv else ())):
        rr=list(r); rr[5]=f'₹{float(rr[5] or 0):,.2f}'; paytv.insert('','end',values=rr)
refresh_payment_vendors(); refresh_payments()
# Dashboard - colorful modern design
_dash_page=ttk.Frame(nb); nb.add(_dash_page,text='Dashboard')
_dash_canvas=tk.Canvas(_dash_page,highlightthickness=0,bg='#eef3f8')
_dash_vsb=ttk.Scrollbar(_dash_page,orient='vertical',command=_dash_canvas.yview)
_dash_canvas.configure(yscrollcommand=_dash_vsb.set)
_dash_vsb.pack(side='right',fill='y'); _dash_canvas.pack(side='left',fill='both',expand=True)
f=tk.Frame(_dash_canvas,bg='#eef3f8')
_dash_win=_dash_canvas.create_window((0,0),window=f,anchor='nw')
f.bind('<Configure>',lambda e:_dash_canvas.configure(scrollregion=_dash_canvas.bbox('all')))
_dash_canvas.bind('<Configure>',lambda e:_dash_canvas.itemconfigure(_dash_win,width=e.width))
def _dash_wheel(e):
    try:
        if nb.tab(nb.select(),'text')=='Dashboard' and not isinstance(e.widget,ttk.Treeview):
            _dash_canvas.yview_scroll(int(-1*(e.delta/120)),'units')
    except Exception: pass
root.bind_all('<MouseWheel>',_dash_wheel,add='+')
# Dashboard background and styles
DASH_BG='#eef3f8'
CARD_COLORS=['#2563eb','#7c3aed','#059669','#ea580c','#0891b2','#db2777','#16a34a','#9333ea','#475569','#b45309','#0f766e','#be123c','#0369a1','#6d28d9','#0f766e','#a16207','#15803d','#c2410c']
DASH_TITLE='#123047'
for widget in list(f.winfo_children()): widget.destroy()

header=tk.Frame(f,bg=DASH_BG)
header.pack(fill='x',padx=0,pady=0)
title_row=tk.Frame(header,bg=DASH_BG)
title_row.pack(fill='x',padx=28,pady=(16,2))
dashboard_title_lbl=tk.Label(title_row,text='',font=('Segoe UI',20,'bold'),bg=DASH_BG,fg=DASH_TITLE)
dashboard_title_lbl.pack(side='left')

def get_restaurant_name():
    row=conn.execute("SELECT value FROM app_settings WHERE key='restaurant_name'").fetchone()
    return (row[0] if row and row[0] else 'CENTRAL STORE').strip() or 'CENTRAL STORE'

def set_restaurant_name():
    dlg=tk.Toplevel(root); dlg.title('Restaurant Name'); dlg.geometry('430x170'); dlg.resizable(False,False); dlg.transient(root); dlg.grab_set()
    tk.Label(dlg,text='Enter Restaurant Name',font=('Segoe UI',11,'bold')).pack(pady=(18,6))
    e=tk.Entry(dlg,width=42,font=('Segoe UI',11)); e.pack(pady=4); e.insert(0,get_restaurant_name()); e.focus_set()
    def save_name():
        name=e.get().strip()
        if not name: return messagebox.showerror('Error','Restaurant Name is required.',parent=dlg)
        conn.execute("INSERT INTO app_settings(key,value) VALUES('restaurant_name',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",(name,)); conn.commit()
        dashboard_title_lbl.config(text=name.upper()+' - INVENTORY DASHBOARD')
        root.title(name+' - Central Store')
        dlg.destroy()
    tk.Button(dlg,text='SAVE',command=save_name,font=('Segoe UI',10,'bold'),bg='#123047',fg='white',bd=0,padx=18,pady=7).pack(pady=12)
    dlg.bind('<Return>',lambda e: save_name())

tk.Button(title_row,text='✎ EDIT RESTAURANT NAME',command=set_restaurant_name,font=('Segoe UI',9,'bold'),bg='#123047',fg='white',activebackground='#1e4b68',activeforeground='white',bd=0,padx=12,pady=6).pack(side='right')
tk.Label(header,text='Live overview of purchases, issues, stock value and wastage',font=('Segoe UI',10),bg=DASH_BG,fg='#526477').pack(anchor='w',padx=30,pady=(0,6))
# V5: MONTH filter - the whole dashboard (cards + day-wise tables) can be shown for ONE month
dash_month_var=tk.StringVar(value=datetime.now().strftime('%Y-%m'))   # opens on the CURRENT month
mbar=tk.Frame(header,bg=DASH_BG); mbar.pack(anchor='w',padx=30,pady=(0,10))
tk.Label(mbar,text='MONTH:',font=('Segoe UI',11,'bold'),bg=DASH_BG,fg=DASH_TITLE).pack(side='left')
dash_month_cb=ttk.Combobox(mbar,textvariable=dash_month_var,state='readonly',width=12,values=['ALL'])
def _dash_month_list():
    vals=[v for v in dash_month_cb['values'] if v!='ALL']
    cm=datetime.now().strftime('%Y-%m')
    if cm not in vals: vals.append(cm)
    return sorted(set(vals),reverse=True)        # newest first
def _dash_month_step(direction):     # +1 = PREVIOUS (older) month, -1 = NEXT (newer) month
    vals=_dash_month_list(); cur=dash_month_var.get()
    if not vals: return
    if cur not in vals: nxt=vals[0]
    else: nxt=vals[max(0,min(len(vals)-1,vals.index(cur)+direction))]
    dash_month_var.set(nxt); dashboard()
_bs=dict(font=('Segoe UI',9,'bold'),bg='#123047',fg='white',bd=0,padx=10,pady=3)
tk.Button(mbar,text='\u25c0 PREVIOUS MONTH',command=lambda:_dash_month_step(1),**_bs).pack(side='left',padx=(10,2))
dash_month_cb.pack(side='left',padx=2)
tk.Button(mbar,text='NEXT MONTH \u25b6',command=lambda:_dash_month_step(-1),**_bs).pack(side='left',padx=(2,6))
tk.Button(mbar,text='THIS MONTH',command=lambda:(dash_month_var.set(datetime.now().strftime('%Y-%m')),dashboard()),font=('Segoe UI',9,'bold'),bg='#059669',fg='white',bd=0,padx=10,pady=3).pack(side='left',padx=4)
tk.Button(mbar,text='ALL MONTHS',command=lambda:(dash_month_var.set('ALL'),dashboard()),font=('Segoe UI',9,'bold'),bg='#475569',fg='white',bd=0,padx=10,pady=3).pack(side='left',padx=4)
dash_month_note=tk.Label(mbar,text='',font=('Segoe UI',9,'bold'),bg=DASH_BG,fg='#b91c1c'); dash_month_note.pack(side='left',padx=12)
dash_month_cb.bind('<<ComboboxSelected>>',lambda e:dashboard())

cards_frame=tk.Frame(f,bg=DASH_BG)
cards_frame.pack(fill='x',expand=False,padx=20,pady=4)
card_specs=[
    ('Departments',''),('Item Categories',''),('Items',''),('Suppliers',''),
    ('Purchase Value','₹'),('GST','₹'),('Issue Total Value','₹'),
    ('Cash Purchases','₹'),('Credit Purchases','₹'),('Vendor Payments','₹'),('Vendor Outstanding','₹'),
    ('Total All Stock Value','₹'),('Total Wastage Amount','₹'),('Total Sales','₹'),('Material Cost','₹'),('Gross Margin','₹'),('Transport Charges (click)','₹')]
card_value_labels=[]
for i,(title,prefix) in enumerate(card_specs):
    r,c=divmod(i,5)
    card=tk.Frame(cards_frame,bg=CARD_COLORS[i],bd=0,highlightthickness=0)
    card.grid(row=r,column=c,sticky='nsew',padx=8,pady=8,ipadx=4,ipady=4)
    tk.Label(card,text=title,font=('Segoe UI',10,'bold'),bg=CARD_COLORS[i],fg='white').pack(anchor='w',padx=14,pady=(12,3))
    val=tk.Label(card,text='0',font=('Segoe UI',18,'bold'),bg=CARD_COLORS[i],fg='white')
    val.pack(anchor='w',padx=14,pady=(0,12)); card_value_labels.append(val)
    if title.startswith('Transport Charges'):
        for _w in (card,val)+tuple(card.winfo_children()):
            try: _w.configure(cursor='hand2'); _w.bind('<Button-1>',lambda e:show_transport_charges())
            except Exception: pass
for c in range(5): cards_frame.grid_columnconfigure(c,weight=1,uniform='cards')
for r in range(4): cards_frame.grid_rowconfigure(r,weight=1,uniform='cards')

bottom=tk.Frame(f,bg=DASH_BG)
bottom.pack(fill='x',padx=28,pady=(2,15))
refresh_btn=tk.Button(bottom,text='↻  REFRESH DASHBOARD',font=('Segoe UI',10,'bold'),bg='#123047',fg='white',activebackground='#1e4b68',activeforeground='white',bd=0,padx=18,pady=8,command=lambda: dashboard())
refresh_btn.pack(side='left')
status_lbl=tk.Label(bottom,text='Ready',font=('Segoe UI',9),bg=DASH_BG,fg='#526477')
status_lbl.pack(side='left',padx=14)

# V5: MONTH-WISE SUMMARY - every month in its own row (double-click a month to filter the whole dashboard)
tk.Label(f,text='MONTH-WISE SUMMARY   (double-click a month to see the whole dashboard for that month)',font=('Segoe UI',13,'bold'),bg=DASH_BG,fg=DASH_TITLE).pack(anchor='w',padx=28,pady=(0,5))
_mw=tk.Frame(f,bg=DASH_BG); _mw.pack(fill='x',padx=28,pady=(0,15))
_mcols=[('month','Month',90,'center'),('pu','Purchase Value',120,'e'),('gst','GST',100,'e'),('cash','Cash Purchases',120,'e'),('credit','Credit Purchases',120,'e'),('iss','Issue Value',120,'e'),('waste','Wastage',90,'e'),('sales','Sales',100,'e'),('cost','Material Cost',110,'e'),('margin','Gross Margin',100,'e'),('trans','Transport',90,'e')]
month_sum_tree=ttk.Treeview(_mw,columns=[c[0] for c in _mcols],show='headings',height=8)
for _k,_l,_w,_a in _mcols: month_sum_tree.heading(_k,text=_l); month_sum_tree.column(_k,width=_w,anchor=_a)
_msb=ttk.Scrollbar(_mw,orient='vertical',command=month_sum_tree.yview); month_sum_tree.configure(yscrollcommand=_msb.set)
month_sum_tree.pack(side='left',fill='both',expand=True); _msb.pack(side='right',fill='y')
month_sum_tree.tag_configure('total',background='#dbeafe',font=('Segoe UI',9,'bold'))
def _dash_pick_month(_e=None):
    sel=month_sum_tree.selection()
    if not sel: return
    m=str(month_sum_tree.item(sel[0],'values')[0])
    dash_month_var.set(m if (len(m)==7 and m[4]=='-') else 'ALL'); dashboard()
month_sum_tree.bind('<Double-1>',_dash_pick_month)

# Day-wise summaries (2 x 2):
#   Department-wise ISSUE per day  |  Category-wise PURCHASE per day
#   TOTAL ISSUE amount per day     |  TOTAL PURCHASE amount per day
day_summary_wrap=tk.Frame(f,bg=DASH_BG)
day_summary_wrap.pack(fill='both',expand=True,padx=28,pady=(0,15))
day_summary_wrap.grid_columnconfigure(0,weight=1,uniform='day_summary')
day_summary_wrap.grid_columnconfigure(1,weight=1,uniform='day_summary')

def _day_table(row,col,title,columns,height=9,span=1):
    fr=tk.Frame(day_summary_wrap,bg=DASH_BG)
    fr.grid(row=row,column=col,columnspan=span,sticky='nsew',padx=(0,8) if col==0 and span==1 else ((8,0) if span==1 else 0),pady=(0,12))
    tk.Label(fr,text=title,font=('Segoe UI',13,'bold'),bg=DASH_BG,fg=DASH_TITLE).pack(anchor='w',pady=(0,5))
    inner=tk.Frame(fr,bg=DASH_BG); inner.pack(fill='both',expand=True)
    tv=ttk.Treeview(inner,columns=[c[0] for c in columns],show='headings',height=height)
    for k,l,w,anc in columns:
        tv.heading(k,text=l); tv.column(k,width=w,anchor=anc)
    sb=ttk.Scrollbar(inner,orient='vertical',command=tv.yview); tv.configure(yscrollcommand=sb.set)
    tv.pack(side='left',fill='both',expand=True); sb.pack(side='right',fill='y')
    tv.tag_configure('total',background='#dbeafe',font=('Segoe UI',9,'bold'))
    return tv

# Row 0: Department-wise issue per day | Category-wise purchase per day
issue_day_tree=_day_table(0,0,'DAY-WISE DEPARTMENT ISSUE AMOUNT',[('date','Date',95,'center'),('department','Department',200,'w'),('amount','Issue Amount',140,'e')])
purchase_day_tree=_day_table(0,1,'DAY-WISE CATEGORY PURCHASE AMOUNT',[('date','Date',95,'center'),('category','Category',220,'w'),('amount','Purchase Amount',140,'e')])
# Row 1: Total issue per day | Total purchase per day
issue_total_tree=_day_table(1,0,'DAY-WISE TOTAL ISSUE AMOUNT',[('date','Date',95,'center'),('lines','Issue Entries',110,'center'),('amount','Total Issue Amount',160,'e')])
transport_day_tree=_day_table(2,0,'DAY-WISE TRANSPORT CHARGES (incl. GST)',[('date','Date',95,'center'),('lines','Invoices',110,'center'),('amount','Transport Amount',160,'e')])
month_cat_tree=_day_table(3,0,'MONTH-WISE CATEGORY TOTAL - PURCHASE VALUE & ISSUE VALUE',[('month','Month',100,'center'),('category','Category',260,'w'),('purchase','Purchase Value (incl. GST)',200,'e'),('issue','Issue Value',200,'e')],height=10,span=2)
purchase_total_tree=_day_table(1,1,'DAY-WISE TOTAL PURCHASE AMOUNT',[('date','Date',95,'center'),('lines','Purchase Lines',110,'center'),('amount','Total Purchase Amount (incl. GST)',200,'e')])

# ---------- V3: dashboard - vendor-wise monthly ledger ----------
vledger_frame=tk.Frame(f,bg=DASH_BG)
vledger_frame.pack(fill='both',expand=False,padx=28,pady=(0,15))
_vl_head=tk.Frame(vledger_frame,bg=DASH_BG); _vl_head.pack(fill='x',pady=(0,5))
tk.Label(_vl_head,text='VENDOR-WISE MONTHLY LEDGER - OPENING / CREDIT / CASH PURCHASES / PAYMENT / PENDING',font=('Segoe UI',13,'bold'),bg=DASH_BG,fg=DASH_TITLE).pack(side='left')
vledger_range=tk.StringVar(value='Last 6 months')
_vl_cb=ttk.Combobox(_vl_head,textvariable=vledger_range,values=['Last 3 months','Last 6 months','Last 12 months','All months'],state='readonly',width=16); _vl_cb.pack(side='right')
_vl_inner=tk.Frame(vledger_frame,bg=DASH_BG); _vl_inner.pack(fill='both',expand=True)
vledger_tree=ttk.Treeview(_vl_inner,columns=('month','vendor','opening','credit','cash','payment','closing'),show='headings',height=10)
for _k,_l,_w,_a in [('month','Month',90,'center'),('vendor','Vendor',240,'w'),('opening','Opening Balance',150,'e'),('credit','Credit Purchases',130,'e'),('cash','Cash Purchases',130,'e'),('payment','Payments Made',130,'e'),('closing','Pending (Closing)',140,'e')]:
    vledger_tree.heading(_k,text=_l); vledger_tree.column(_k,width=_w,anchor=_a)
_vl_sb=ttk.Scrollbar(_vl_inner,orient='vertical',command=vledger_tree.yview); vledger_tree.configure(yscrollcommand=_vl_sb.set)
vledger_tree.pack(side='left',fill='both',expand=True); _vl_sb.pack(side='right',fill='y')
vledger_tree.tag_configure('total',background='#dbeafe',font=('Segoe UI',9,'bold'))
def refresh_dashboard_vendor_ledger():
    vledger_tree.delete(*vledger_tree.get_children())
    data=_vendor_ledger_data(); cur=today()[:7]; allm=_ledger_all_months(data)
    n={'Last 3 months':3,'Last 6 months':6,'Last 12 months':12}.get(vledger_range.get())
    if n: months=_ym_list(_shift_month(cur,-(n-1)),cur)
    else: months=_ym_list(min(allm[0],cur),cur) if allm else [cur]
    shown=False
    for ym in reversed(months):
        block=[]; S=[0.0,0.0,0.0,0.0,0.0]
        for name in sorted(data,key=lambda x:x.lower()):
            op,cr,pa,cl=_ledger_values(data[name],ym); cash=data[name].get('cash',{}).get(ym,0.0)
            if max(abs(op),abs(cr),abs(pa),abs(cash))<0.005: continue
            block.append((ym,name,f'₹{op:,.2f}',f'₹{cr:,.2f}',f'₹{cash:,.2f}',f'₹{pa:,.2f}',f'₹{cl:,.2f}'))
            for i,v in enumerate((op,cr,cash,pa,cl)): S[i]+=v
        if block:
            shown=True
            vledger_tree.insert('', 'end',values=(ym,'ALL VENDORS',f'₹{S[0]:,.2f}',f'₹{S[1]:,.2f}',f'₹{S[2]:,.2f}',f'₹{S[3]:,.2f}',f'₹{S[4]:,.2f}'),tags=('total',))
            for b in block: vledger_tree.insert('', 'end',values=b)
    if not shown: vledger_tree.insert('', 'end',values=('-','No vendor activity yet','-','-','-','-','-'))
_vl_cb.bind('<<ComboboxSelected>>',lambda e:refresh_dashboard_vendor_ledger())

sales_dash_frame=tk.Frame(f,bg=DASH_BG)
sales_dash_frame.pack(fill='both',expand=False,padx=28,pady=(0,15))
tk.Label(sales_dash_frame,text='DEPARTMENT-WISE SALES & COSTING',font=('Segoe UI',13,'bold'),bg=DASH_BG,fg=DASH_TITLE).pack(anchor='w',pady=(0,5))
sales_dash_tree=ttk.Treeview(sales_dash_frame,columns=('department','qty','sales','cost','margin'),show='headings',height=4)
for k,l,w in [('department','Department',180),('qty','Items Sold',100),('sales','Sales',130),('cost','Material Cost',140),('margin','Gross Margin',140)]:sales_dash_tree.heading(k,text=l);sales_dash_tree.column(k,width=w,anchor='e' if k!='department' else 'w')
sales_dash_tree.pack(fill='x',expand=True)

# Department-wise cash purchase summary for purchases directly transferred to a department.
cash_dept_frame=tk.Frame(f,bg=DASH_BG)
cash_dept_frame.pack(fill='both',expand=False,padx=28,pady=(0,15))
tk.Label(cash_dept_frame,text='DEPARTMENT-WISE CASH PURCHASE (DIRECT TRANSFER)',font=('Segoe UI',13,'bold'),bg=DASH_BG,fg=DASH_TITLE).pack(anchor='w',pady=(0,5))
cash_dept_tree=ttk.Treeview(cash_dept_frame,columns=('department','amount','invoices','items'),show='headings',height=5)
for k,l,w in [('department','Department',220),('amount','Cash Purchase Amount',180),('invoices','Invoices',90),('items','Items',80)]:
    cash_dept_tree.heading(k,text=l); cash_dept_tree.column(k,width=w,anchor='e' if k!='department' else 'w')
cash_dept_tree.tag_configure('total',background='#dbeafe',font=('Segoe UI',9,'bold')); cash_dept_tree.pack(fill='x',expand=True)

expiry_alert_frame=tk.Frame(f,bg=DASH_BG)
expiry_alert_frame.pack(fill='both',expand=False,padx=28,pady=(0,15))
tk.Label(expiry_alert_frame,text='EXPIRY ALERTS - NEXT 30 DAYS',font=('Segoe UI',13,'bold'),bg=DASH_BG,fg=DASH_TITLE).pack(anchor='w',pady=(0,5))
expiry_tree=ttk.Treeview(expiry_alert_frame,columns=('item','category','expiry','days','stock','status'),show='headings',height=5)
for k,l,w in [('item','Item',180),('category','Category',170),('expiry','Expiry Date',110),('days','Days Left',90),('stock','Current Stock',150),('status','Status',150)]:
    expiry_tree.heading(k,text=l); expiry_tree.column(k,width=w,anchor='center' if k in ('expiry','days','status') else 'w')
expiry_tree.pack(fill='x',expand=True)
expiry_tree.tag_configure('urgent',background='#fecaca',foreground='#991b1b')
expiry_tree.tag_configure('soon',background='#fef3c7',foreground='#92400e')


def dashboard_issue_amount(issue_id):
    """Value a department issue at GST-exclusive FIFO source cost.
    GST is tracked separately in purchase/tax reporting, not added to consumption cost.
    """
    try:
        allocs=conn.execute('SELECT source_type,source_id,qty,rate FROM issue_allocations WHERE issue_id=?',(issue_id,)).fetchall()
        if not allocs:
            row=conn.execute('SELECT COALESCE(issue_cost,0) FROM issues WHERE id=?',(issue_id,)).fetchone()
            return float(row[0] or 0) if row else 0.0
        total=0.0
        for source_type,source_id,base_qty,rate in allocs:
            total+=float(base_qty or 0)*float(rate or 0)
        return total
    except Exception:
        row=conn.execute('SELECT COALESCE(issue_cost,0) FROM issues WHERE id=?',(issue_id,)).fetchone()
        return float(row[0] or 0) if row else 0.0

def _transport_rows():
    """Invoice-wise transport charges (with GST). Returns (rows, grand_total). READ-ONLY."""
    rows=[]; tot=0.0
    for dt,sup,inv,tr,tg in conn.execute("SELECT c.dt,c.supplier,c.invoice,COALESCE(c.transport,0),COALESCE(c.transport_gst,0) FROM purchase_invoice_charges c WHERE COALESCE(c.transport,0)>0 AND EXISTS(SELECT 1 FROM purchases p WHERE p.dt=c.dt AND p.supplier=c.supplier AND p.invoice=c.invoice)"):
        gamt=float(tr)*float(tg)/100.0; t=float(tr)+gamt; tot+=t
        g=conn.execute("SELECT COALESCE(grn_no,'') FROM purchases WHERE dt=? AND supplier=? AND invoice=? LIMIT 1",(dt,sup,inv)).fetchone()
        rows.append((norm_date(dt),sup,inv,(g[0] if g else ''),float(tr),gamt,t))
    rows.sort(key=lambda r:(r[0],r[1],r[2]),reverse=True)
    return rows,tot
def show_transport_charges():
    rows,tot=_transport_rows()
    win=tk.Toplevel(root); win.title('Transport Charges - Invoice wise'); win.geometry('900x460'); win.transient(root)
    tk.Label(win,text=f'TRANSPORT CHARGES  |  Total (incl. GST): ₹{tot:,.2f}',font=('Segoe UI',12,'bold')).pack(anchor='w',padx=12,pady=8)
    fr=tk.Frame(win); fr.pack(fill='both',expand=True,padx=10,pady=(0,10))
    cols=[('date','Date',90,'center'),('vendor','Vendor',200,'w'),('invoice','Invoice',120,'w'),('grn','GRN No',90,'center'),('transport','Transport',110,'e'),('gst','Transport GST',110,'e'),('total','Total',120,'e')]
    tv=ttk.Treeview(fr,columns=[c[0] for c in cols],show='headings')
    for k,l,w,a in cols: tv.heading(k,text=l); tv.column(k,width=w,anchor=a)
    sb=ttk.Scrollbar(fr,orient='vertical',command=tv.yview); tv.configure(yscrollcommand=sb.set); tv.pack(side='left',fill='both',expand=True); sb.pack(side='right',fill='y')
    for r in rows: tv.insert('','end',values=(r[0],r[1],r[2],r[3],f'₹{r[4]:,.2f}',f'₹{r[5]:,.2f}',f'₹{r[6]:,.2f}'))
    if not rows: tv.insert('','end',values=('No transport charges','','','','','',''))

def _dash_month_table():
    """One row per month (always ALL months): purchases, GST, cash, credit, issues, wastage, sales, cost, margin, transport."""
    M={}
    def g(m): return M.setdefault(m,{'pu':0.0,'gst':0.0,'cash':0.0,'credit':0.0,'iss':0.0,'waste':0.0,'sales':0.0,'cost':0.0,'margin':0.0,'trans':0.0})
    for dt,q,cap,u,r,p,gs in conn.execute('SELECT substr(dt,1,7),qty,pack_qty,uom,rate,pack_size,gst FROM purchases').fetchall():
        v=purchase_total_amount(q,cap,u,r,p); x=g(str(dt)); x['pu']+=v; x['gst']+=v*float(gs or 0)/100
    for vendor,invoice,dt,ptype in conn.execute("SELECT supplier,invoice,dt,UPPER(COALESCE(purchase_type,'CREDIT')) FROM purchases GROUP BY supplier,invoice,dt,UPPER(COALESCE(purchase_type,'CREDIT'))").fetchall():
        a=purchase_invoice_total_for(vendor,invoice,dt,ptype); g(str(dt)[:7])['cash' if ptype=='CASH' else 'credit']+=a
    for iid,dt in conn.execute('SELECT id,substr(dt,1,7) FROM issues').fetchall(): g(str(dt))['iss']+=dashboard_issue_amount(iid)
    for wid,item,q,u,dt,am in conn.execute('SELECT id,item,qty,unit,dt,COALESCE(amount,0) FROM wastage').fetchall():
        g(str(dt)[:7])['waste']+=(wastage_fifo_cost(item,float(q or 0),u,wid,dt) if float(am or 0)==0 else float(am))
    for dt,s_,c_,m_ in conn.execute('SELECT substr(dt,1,7),COALESCE(SUM(total_sales),0),COALESCE(SUM(total_cost),0),COALESCE(SUM(gross_margin),0) FROM sales GROUP BY 1').fetchall():
        x=g(str(dt)); x['sales']+=float(s_ or 0); x['cost']+=float(c_ or 0); x['margin']+=float(m_ or 0)
    for r in _transport_rows()[0]: g(str(r[0])[:7])['trans']+=r[6]
    keys=sorted([k for k in M if len(k)==7 and k[4]=='-'],reverse=True)
    fm=lambda v:f'\u20b9{v:,.2f}'
    rows=[(k,fm(M[k]['pu']),fm(M[k]['gst']),fm(M[k]['cash']),fm(M[k]['credit']),fm(M[k]['iss']),fm(M[k]['waste']),fm(M[k]['sales']),fm(M[k]['cost']),fm(M[k]['margin']),fm(M[k]['trans'])) for k in keys]
    tot={f:sum(M[k][f] for k in keys) for f in ('pu','gst','cash','credit','iss','waste','sales','cost','margin','trans')}
    grand=('GRAND TOTAL',fm(tot['pu']),fm(tot['gst']),fm(tot['cash']),fm(tot['credit']),fm(tot['iss']),fm(tot['waste']),fm(tot['sales']),fm(tot['cost']),fm(tot['margin']),fm(tot['trans']))
    return rows,grand

def _dashboard_impl():
    dashboard_title_lbl.config(text=get_restaurant_name().upper()+' - INVENTORY DASHBOARD')
    _m=dash_month_var.get().strip() if 'dash_month_var' in globals() else ''
    if _m.upper()=='ALL' or len(_m)!=7: _m=''
    _W=" WHERE substr(dt,1,7)=?" if _m else ""; _WP=" WHERE substr(p.dt,1,7)=?" if _m else ""; _A=(_m,) if _m else ()
    _mrows,_mgrand=_dash_month_table()
    try: dash_month_cb['values']=['ALL']+sorted({r_[0] for r_ in _mrows}|{datetime.now().strftime('%Y-%m')},reverse=True)
    except Exception: pass
    for _x in month_sum_tree.get_children(): month_sum_tree.delete(_x)
    if _mrows: month_sum_tree.insert('', 'end', values=_mgrand, tags=('total',))
    for _r in _mrows: month_sum_tree.insert('', 'end', values=_r)
    _me=''
    if _m:
        try: _y,_mo=int(_m[:4]),int(_m[5:7]); _me=(datetime(_y+(_mo==12),(_mo%12)+1,1)-timedelta(days=1)).strftime('%Y-%m-%d')
        except Exception: _me=''
    try:
        dash_month_note.config(text=(f'Showing {_m} only  |  Stock Value = as on {_me if _me and _me<today() else today()}  |  Vendor Outstanding, Payments & counts = overall' if _m else ''))
    except Exception: pass
    d=conn.execute('SELECT COUNT(*) FROM departments').fetchone()[0]
    c=conn.execute('SELECT COUNT(*) FROM categories WHERE UPPER(TRIM(name))<>\'UNCATEGORIZED\'').fetchone()[0]
    it=conn.execute('SELECT COUNT(*) FROM items').fetchone()[0]
    sup=conn.execute('SELECT COUNT(*) FROM suppliers').fetchone()[0]
    pu=sum(purchase_total_amount(r[0],r[1],r[2],r[3],r[4]) for r in conn.execute('SELECT qty,pack_qty,uom,rate,pack_size FROM purchases'+_W,_A))
    gst=sum(purchase_total_amount(r[0],r[1],r[2],r[3],r[4])*float(r[5] or 0)/100 for r in conn.execute('SELECT qty,pack_qty,uom,rate,pack_size,gst FROM purchases'+_W,_A))
    issue_value=sum(dashboard_issue_amount(r[0]) for r in conn.execute('SELECT id FROM issues'+_W,_A))
    if _me and _me<today():
        total_stock_value=0.0        # stock value AS ON the end of the selected month
        for (_n,) in conn.execute('SELECT name FROM items').fetchall():
            if _asof_numbers(_n,_me)[4]>0: total_stock_value+=float(current_stock_value(_n,_me) or 0)
    else:
        total_stock_value=sum((0.0 if (current_stock_rate_per_pack(r[0]) is None and stock_numbers(r[0])[4]>0) else current_stock_value(r[0])) for r in conn.execute('SELECT name FROM items'))
    total_wastage=sum(wastage_fifo_cost(r[1],float(r[2] or 0),r[3],r[0],r[4]) if float(r[5] or 0)==0 else float(r[5]) for r in conn.execute('SELECT id,item,qty,unit,dt,COALESCE(amount,0) FROM wastage'+_W,_A))
    cash=0.0
    credit=0.0
    for vendor,invoice,dt,ptype in conn.execute("SELECT supplier,invoice,dt,UPPER(COALESCE(purchase_type,'CREDIT')) FROM purchases"+_W+" GROUP BY supplier,invoice,dt,UPPER(COALESCE(purchase_type,'CREDIT'))",_A):
        amt=purchase_invoice_total_for(vendor,invoice,dt,ptype)
        if ptype=='CASH': cash += amt
        else: credit += amt
    payments=float(conn.execute("SELECT COALESCE(SUM(amount),0) FROM vendor_transactions WHERE type='PAYMENT'"+(" AND substr(dt,1,7)=?" if _m else ""),_A).fetchone()[0] or 0)
    outstanding=sum(vendor_outstanding(r[0]) for r in conn.execute('SELECT name FROM suppliers'))
    sales_total=float(conn.execute('SELECT COALESCE(SUM(total_sales),0) FROM sales'+_W,_A).fetchone()[0] or 0)
    sales_cost=float(conn.execute('SELECT COALESCE(SUM(total_cost),0) FROM sales'+_W,_A).fetchone()[0] or 0)
    sales_margin=float(conn.execute('SELECT COALESCE(SUM(gross_margin),0) FROM sales'+_W,_A).fetchone()[0] or 0)
    vals=[str(d),str(c),str(it),str(sup),f'₹{pu:,.2f}',f'₹{gst:,.2f}',f'₹{issue_value:,.2f}',f'₹{cash:,.2f}',f'₹{credit:,.2f}',f'₹{payments:,.2f}',f'₹{outstanding:,.2f}',f'₹{total_stock_value:,.2f}',f'₹{total_wastage:,.2f}',f'₹{sales_total:,.2f}',f'₹{sales_cost:,.2f}',f'₹{sales_margin:,.2f}',f'₹{sum(r_[6] for r_ in _transport_rows()[0] if (not _m or str(r_[0])[:7]==_m)):,.2f}']
    for lbl,val in zip(card_value_labels,vals): lbl.config(text=val)

    # ---- Day-wise tables ----
    # Purchase amount = line total incl. GST (Qty x Rate x (1+GST%)). Issue amount = FIFO cost (excl. GST).
    p_cat={}; p_day={}
    for dt,cat,q,cap,uom,rate,pack,gst in conn.execute("""SELECT substr(p.dt,1,10),COALESCE(NULLIF(TRIM(p.category),''),'UNASSIGNED'),
                                                          p.qty,p.pack_qty,p.uom,p.rate,p.pack_size,p.gst FROM purchases p"""+_WP,_A):
        amt=purchase_invoice_amount(q,cap,uom,rate,pack,gst); dt=norm_date(dt)
        p_cat[(dt,cat)]=p_cat.get((dt,cat),0.0)+amt
        d=p_day.setdefault(dt,[0.0,0]); d[0]+=amt; d[1]+=1
    i_dep={}; i_day={}
    for iid,dt,dep in conn.execute("SELECT id,substr(dt,1,10),COALESCE(NULLIF(TRIM(department),''),'UNASSIGNED') FROM issues"+_W,_A):
        amt=dashboard_issue_amount(iid); dt=norm_date(dt)
        i_dep[(dt,dep)]=i_dep.get((dt,dep),0.0)+amt
        d=i_day.setdefault(dt,[0.0,0]); d[0]+=amt; d[1]+=1
    def _fill(tree,rows,empty,grand=None):
        for x in tree.get_children(): tree.delete(x)
        if grand and rows: tree.insert('', 'end', values=grand, tags=('total',))
        for r in rows: tree.insert('', 'end', values=r)
        if not rows: tree.insert('', 'end', values=empty)
    def _desc_date(d):   # newest date first, then name A-Z
        return sorted(sorted(d.items(),key=lambda x:x[0][1].lower()),key=lambda x:x[0][0],reverse=True)
    _gi=sum(v[0] for v in i_day.values()); _gp=sum(v[0] for v in p_day.values())
    _fill(issue_day_tree,[(dt,dep,f"₹{a:,.2f}") for (dt,dep),a in _desc_date(i_dep)],('No issues','-','₹0.00'),('GRAND TOTAL','ALL DEPARTMENTS',f"₹{_gi:,.2f}"))
    _fill(purchase_day_tree,[(dt,cat,f"₹{a:,.2f}") for (dt,cat),a in _desc_date(p_cat)],('No purchases','-','₹0.00'),('GRAND TOTAL','ALL CATEGORIES',f"₹{_gp:,.2f}"))
    t_day={}
    for r in _transport_rows()[0]:
        if _m and str(r[0])[:7]!=_m: continue
        d=t_day.setdefault(r[0],[0.0,0]); d[0]+=r[6]; d[1]+=1
    _fill(transport_day_tree,[(dt,str(v[1]),f"₹{v[0]:,.2f}") for dt,v in sorted(t_day.items(),reverse=True)],('No transport','0','₹0.00'),('GRAND TOTAL',str(sum(v[1] for v in t_day.values())),f"₹{sum(v[0] for v in t_day.values()):,.2f}"))
    _fill(issue_total_tree,[(dt,str(v[1]),f"₹{v[0]:,.2f}") for dt,v in sorted(i_day.items(),reverse=True)],('No issues','0','₹0.00'),('GRAND TOTAL',str(sum(v[1] for v in i_day.values())),f"₹{_gi:,.2f}"))
    _fill(purchase_total_tree,[(dt,str(v[1]),f"₹{v[0]:,.2f}") for dt,v in sorted(p_day.items(),reverse=True)],('No purchases','0','₹0.00'),('GRAND TOTAL',str(sum(v[1] for v in p_day.values())),f"₹{_gp:,.2f}"))
    # ---- Month-wise category totals: purchase value (incl. GST) and issue value, by item category ----
    m_p={}; m_i={}
    for (dt,cat),a in p_cat.items(): m_p[(dt[:7],cat)]=m_p.get((dt[:7],cat),0.0)+a
    _icat={r[0]:(r[1] or '').strip() for r in conn.execute('SELECT name,category FROM items')}
    for iid,dt,it in conn.execute("SELECT id,substr(dt,1,10),item FROM issues"):
        cat=_icat.get(it) or 'UNASSIGNED'; k=(norm_date(dt)[:7],cat)
        m_i[k]=m_i.get(k,0.0)+dashboard_issue_amount(iid)
    keys=sorted(set(m_p)|set(m_i),key=lambda k:(k[0],k[1].lower())); keys=sorted(keys,key=lambda k:k[0],reverse=True)
    _fill(month_cat_tree,[(m,c,f"₹{m_p.get((m,c),0):,.2f}",f"₹{m_i.get((m,c),0):,.2f}") for m,c in keys],('No data','-','₹0.00','₹0.00'),
          ('GRAND TOTAL','ALL CATEGORIES',f"₹{sum(m_p.values()):,.2f}",f"₹{sum(m_i.values()):,.2f}"))

    # Department-wise sales and material costing summary.
    # Add a compact section only once; it is refreshed on every dashboard call.
    if 'sales_dash_tree' in globals():
        for iid in sales_dash_tree.get_children(): sales_dash_tree.delete(iid)
        rows=conn.execute("SELECT department,COALESCE(SUM(qty),0),COALESCE(SUM(total_sales),0),COALESCE(SUM(total_cost),0),COALESCE(SUM(gross_margin),0) FROM sales"+_W+" GROUP BY department ORDER BY department",_A).fetchall()
        for r in rows: sales_dash_tree.insert('', 'end', values=(r[0],f'{float(r[1] or 0):g}',f'₹{float(r[2] or 0):,.2f}',f'₹{float(r[3] or 0):,.2f}',f'₹{float(r[4] or 0):,.2f}'))
        if not rows: sales_dash_tree.insert('', 'end', values=('No sales yet','0','₹0.00','₹0.00','₹0.00'))

    # Department-wise cash purchase summary. Only CASH purchase lines marked Direct Issue=YES
    # are attributed to a department; ordinary cash purchases kept in main stock remain unassigned.
    if 'cash_dept_tree' in globals():
        for iid in cash_dept_tree.get_children(): cash_dept_tree.delete(iid)
        cash_data={}
        # A line issued to several departments is stored as 'MULTIPLE'. Split it by the real
        # department issues (pro-rata on issued qty) so every department is shown by name.
        for pid,dt0,item0,q,cap,uom,rate,pack,gst,dep,inv in conn.execute("SELECT id,dt,item,qty,pack_qty,uom,rate,pack_size,gst,purchase_department,invoice FROM purchases WHERE UPPER(COALESCE(purchase_type,'CREDIT'))='CASH' AND UPPER(COALESCE(direct_issue,'NO'))='YES'"+(" AND substr(dt,1,7)=?" if _m else ""),_A).fetchall():
            line_amt=purchase_invoice_amount(q,cap,uom,rate,pack,gst)
            iss=conn.execute("SELECT COALESCE(NULLIF(TRIM(department),''),'UNASSIGNED'),COALESCE(qty,0) FROM issues WHERE note LIKE ?",(f'%[Purchase ID {pid}]',)).fetchall()
            if not iss:
                iss=conn.execute("SELECT COALESCE(NULLIF(TRIM(department),''),'UNASSIGNED'),COALESCE(qty,0) FROM issues WHERE dt=? AND item=? AND note=?",(dt0,item0,f'Direct Transfer from Purchase Invoice {inv}')).fetchall()
            split={}
            for dn,iq in iss: split[dn]=split.get(dn,0.0)+float(iq or 0)
            tot=sum(split.values())
            if tot>1e-9: parts=[(dn,line_amt*v/tot) for dn,v in split.items()]
            else: parts=[(((dep or 'UNASSIGNED').strip() or 'UNASSIGNED'),line_amt)]
            for d,amt in parts:
                row=cash_data.setdefault(d,{'amount':0.0,'invoices':set(),'items':0})
                row['amount'] += amt; row['invoices'].add(inv); row['items'] += 1
        if cash_data:
            _allinv=set().union(*[r_['invoices'] for r_ in cash_data.values()])
            cash_dept_tree.insert('', 'end', values=('GRAND TOTAL',f"₹{sum(r_['amount'] for r_ in cash_data.values()):,.2f}",str(len(_allinv)),str(sum(r_['items'] for r_ in cash_data.values()))),tags=('total',))
        for dep in sorted(cash_data):
            row=cash_data[dep]
            cash_dept_tree.insert('', 'end', values=(dep,f"₹{row['amount']:,.2f}",str(len(row['invoices'])),str(row['items'])))
        if not cash_data:
            cash_dept_tree.insert('', 'end', values=('No department cash purchases yet','₹0.00','0','0'))

    # Expiry alerts: highlight stock that will expire within the next 30 days.
    for iid in expiry_tree.get_children(): expiry_tree.delete(iid)
    alert_rows={}
    cutoff=(datetime.strptime(today(),'%Y-%m-%d')+timedelta(days=30)).strftime('%Y-%m-%d')
    for table in ('purchases','opening_stock'):
        if table=='purchases':
            q="SELECT p.item,p.category,p.expiry_date FROM purchases p JOIN items i ON LOWER(TRIM(i.name))=LOWER(TRIM(p.item)) WHERE p.expiry_date>=? AND p.expiry_date<=? AND p.expiry_date<>''"; args=(today(),cutoff)
        else:
            q="SELECT o.item,COALESCE(i.category,''),o.expiry_date FROM opening_stock o JOIN items i ON LOWER(TRIM(i.name))=LOWER(TRIM(o.item)) WHERE o.expiry_date>=? AND o.expiry_date<=? AND o.expiry_date<>''"; args=(today(),cutoff)
        for item,cat,exp in conn.execute(q,args):
            try: dleft=(datetime.strptime(exp,'%Y-%m-%d')-datetime.strptime(today(),'%Y-%m-%d')).days
            except Exception: continue
            try: cur=stock_numbers(item)[4]
            except Exception: cur=0
            if cur<=1e-9: continue
            key=(item,cat or 'UNASSIGNED',exp)
            alert_rows[key]=dleft
    for (item,cat,exp),dleft in sorted(alert_rows.items(),key=lambda x:(x[1],x[0][0])):
        cur=stock_numbers(item)[4]
        base=(item_info(item)[2] if item_info(item) else '') or 'UNIT'
        tag='urgent' if dleft<=7 else 'soon'
        status='EXPIRES IN 7 DAYS' if dleft<=7 else 'EXPIRES WITHIN 30 DAYS'
        expiry_tree.insert('', 'end', values=(item,cat,exp,dleft,f'{cur:g} {base}',status),tags=(tag,))
    if not alert_rows:
        expiry_tree.insert('', 'end', values=('No upcoming expiries','-','-','-','-','No alerts'))

    try: refresh_dashboard_vendor_ledger()
    except Exception as _vle: print('Vendor ledger dashboard skipped:',_vle)
    status_lbl.config(text=f'Last refreshed: {datetime.now().strftime("%Y-%m-%d %H:%M:%S")}')

def dashboard(*_a):
    try: auto_expire_to_wastage()
    except Exception as ex: print('Auto expiry:',ex)
    with _FastRead(): return _dashboard_impl()


dashboard()
root.title(get_restaurant_name()+' - Central Store')

def on_tab(e):
    name=nb.tab(nb.select(),'text')
    if name=='Item Master': refresh_item_lists()
    if name=='Purchase Order': po_refresh_dropdowns()
    if name=='Vendor Contracts': ct_refresh_dropdowns(); ct_refresh_table()
    if name=='Current Stock': _heal_missing_items(); stock()
    if name=='Reports': fill_filters(); show_report()
    if name=='Vendor Master': refresh_vendors(); refresh_purchase_dropdowns()
    if name=='Vendor Payments': refresh_payment_vendors(); pay_vendor_summary()
    if name=='Recipe Master': refresh_recipe_dropdowns(); refresh_recipe_tree()
    if name=='Sales Entry': refresh_sales_dropdowns(); refresh_sales()
    if name=='Expenses': refresh_expenses_dropdowns(); refresh_expenses()
    if name=='Dashboard': dashboard()
# ======================================================================
# V3: Users tab (Admin only), permissions, status bar
# ======================================================================
ALL_TAB_NAMES=[nb.tab(_t,'text') for _t in nb.tabs()]
def effective_tabs(role,allowed_json):
    """None = every tab. Otherwise a list of tab names."""
    if role=='ADMIN': return None
    try:
        custom=json.loads(allowed_json) if allowed_json else None
    except Exception:
        custom=None
    if isinstance(custom,list) and custom: return [str(x) for x in custom]
    d=ROLE_DEFAULT_TABS.get(role,[])
    if d=='ALL_EXCEPT_USERS': return [n for n in ALL_TAB_NAMES if n!='Users']
    return list(d or [])

def change_my_password(old,new):
    if REMOTE_MODE: _server_call('/change_password',{'token':SESSION['token'],'old':old,'new':new})
    else: _local_change_password(SESSION['user'],old,new)

def open_change_password():
    w=tk.Toplevel(root); w.title('Change My Password'); w.transient(root); w.grab_set(); w.resizable(False,False)
    es={}
    for i,(k,l) in enumerate([('old','Old Password'),('new','New Password (min 6)'),('new2','Confirm New Password')]):
        ttk.Label(w,text=l).grid(row=i,column=0,padx=12,pady=6,sticky='e')
        e=ttk.Entry(w,width=28,show='*'); e.grid(row=i,column=1,padx=12,pady=6); es[k]=e
    def save():
        if len(es['new'].get())<6: return messagebox.showerror('Password','New password must be at least 6 characters.',parent=w)
        if es['new'].get()!=es['new2'].get(): return messagebox.showerror('Password','New passwords do not match.',parent=w)
        try: change_my_password(es['old'].get(),es['new'].get())
        except Exception as ex: return messagebox.showerror('Password',str(ex),parent=w)
        messagebox.showinfo('Password','Password changed.',parent=w); w.destroy()
    ttk.Button(w,text='SAVE',command=save,style='Save.TButton').grid(row=3,column=1,pady=10,sticky='w')
    es['old'].focus_set()

def do_logout():
    if not messagebox.askyesno('Logout','Logout and switch user?'): return
    try: conn.close()
    except Exception: pass
    try: subprocess.Popen([sys.executable]+sys.argv,cwd=str(BASE))
    except Exception as ex: return messagebox.showerror('Logout',str(ex))
    try: root.destroy()
    except Exception: pass
    os._exit(0)

# ----- Users tab (Admin only) -----
usel=[None]; utabs=[None]
def refresh_users():
    if SESSION['role']!='ADMIN': return
    utv.delete(*utv.get_children())
    for r in conn.execute("SELECT id,username,role,COALESCE(location,''),COALESCE(allowed_tabs,''),active,COALESCE(last_login,'') FROM app_users ORDER BY username").fetchall():
        try: n=len(json.loads(r[4])) if r[4] else 0
        except Exception: n=0
        utv.insert('', 'end',values=(r[0],r[1],r[2],r[3],(f'{n} custom tabs' if n else 'Role default'),'Yes' if r[5] else 'DISABLED',r[6]))
def clear_user_form():
    usel[0]=None; utabs[0]=None
    for e in ue.values(): e.delete(0,'end')
    ue['role'].set('STORE'); utabs_lbl.config(text='Role default')
    uactive.set(1); utv.selection_remove(utv.selection())
def _active_admin_count():
    return conn.execute("SELECT COUNT(*) FROM app_users WHERE role='ADMIN' AND active=1").fetchone()[0]
def pick_user_tabs():
    names=[n for n in ALL_TAB_NAMES if n!='Users']
    w=tk.Toplevel(root); w.title('Allowed Tabs'); w.transient(root); w.grab_set()
    ttk.Label(w,text='Tick the tabs this user may open.\nTick nothing = use the Role default.',justify='left').pack(padx=14,pady=8)
    cur=set(utabs[0] or []); vs={}
    for n in names:
        v=tk.IntVar(value=1 if n in cur else 0); vs[n]=v; ttk.Checkbutton(w,text=n,variable=v).pack(anchor='w',padx=22)
    def ok():
        chosen=[n for n in names if vs[n].get()]
        utabs[0]=chosen or None; utabs_lbl.config(text=(f'{len(chosen)} custom tabs' if chosen else 'Role default')); w.destroy()
    ttk.Button(w,text='OK',command=ok,style='Save.TButton').pack(pady=10)
def edit_user(_=None):
    s=utv.selection()
    if not s: return
    uid=int(utv.item(s[0],'values')[0])
    r=conn.execute("SELECT id,username,role,COALESCE(location,''),COALESCE(allowed_tabs,''),active FROM app_users WHERE id=?",(uid,)).fetchone()
    if not r: return
    usel[0]=r[0]
    for e in ue.values():
        if isinstance(e,ttk.Entry): e.delete(0,'end')
    ue['username'].insert(0,r[1]); ue['location'].insert(0,r[3]); ue['role'].set(r[2]); uactive.set(1 if r[5] else 0)
    try: utabs[0]=json.loads(r[4]) if r[4] else None
    except Exception: utabs[0]=None
    utabs_lbl.config(text=(f'{len(utabs[0])} custom tabs' if utabs[0] else 'Role default'))
def save_user():
    name=ue['username'].get().strip(); pw=ue['password'].get(); role=ue['role'].get(); loc=ue['location'].get().strip()
    if not name: return messagebox.showerror('Users','Username is required.')
    if role not in ROLES: return messagebox.showerror('Users','Select a role.')
    if pw and len(pw)<6: return messagebox.showerror('Users','Password must be at least 6 characters.')
    tabs_json=json.dumps(utabs[0]) if utabs[0] else ''
    act=1 if uactive.get() else 0
    try:
        if usel[0]:
            cur=conn.execute('SELECT role,active FROM app_users WHERE id=?',(usel[0],)).fetchone()
            if cur and cur[0]=='ADMIN' and cur[1] and (role!='ADMIN' or not act) and _active_admin_count()<=1:
                return messagebox.showerror('Users','At least one active ADMIN must remain.')
            conn.execute('UPDATE app_users SET username=?,role=?,location=?,allowed_tabs=?,active=? WHERE id=?',(name,role,loc,tabs_json,act,usel[0]))
            if pw: conn.execute('UPDATE app_users SET pw_hash=? WHERE id=?',(_hash_pw(pw),usel[0]))
        else:
            if not pw: return messagebox.showerror('Users','Set a password for the new user.')
            conn.execute('INSERT INTO app_users(username,pw_hash,role,location,allowed_tabs,active,created_at) VALUES(?,?,?,?,?,?,?)',(name,_hash_pw(pw),role,loc,tabs_json,act,_now_s()))
        conn.commit()
    except sqlite3.IntegrityError:
        conn.rollback(); return messagebox.showerror('Users','This username already exists.')
    clear_user_form(); refresh_users()
    messagebox.showinfo('Users','User saved. Changes apply the next time that user logs in.')
def delete_user():
    s=utv.selection()
    if not s: return
    v=utv.item(s[0],'values'); uid=int(v[0])
    if v[1].lower()==SESSION['user'].lower(): return messagebox.showerror('Users','You cannot delete your own login.')
    r=conn.execute('SELECT role,active FROM app_users WHERE id=?',(uid,)).fetchone()
    if r and r[0]=='ADMIN' and r[1] and _active_admin_count()<=1: return messagebox.showerror('Users','At least one active ADMIN must remain.')
    if messagebox.askyesno('Users',f'Delete login "{v[1]}"?'):
        conn.execute('DELETE FROM app_users WHERE id=?',(uid,)); conn.commit(); clear_user_form(); refresh_users()
def show_login_history():
    w=tk.Toplevel(root); w.title('Login History (last 200)'); w.geometry('760x420')
    tv=ttk.Treeview(w,columns=('dt','user','loc','device','result'),show='headings')
    for k,l,wd in [('dt','Date / Time',150),('user','User',140),('loc','Location',160),('device','Device',160),('result','Result',90)]: tv.heading(k,text=l); tv.column(k,width=wd)
    tv.pack(fill='both',expand=True,padx=8,pady=8)
    for r in conn.execute('SELECT dt,username,location,device,result FROM login_log ORDER BY id DESC LIMIT 200').fetchall(): tv.insert('', 'end',values=r)

if SESSION['role']=='ADMIN':
    _uf=ttk.Frame(nb,style='Color.TFrame'); nb.add(_uf,text='Users')
    _ub=tk.Frame(_uf,bg='#be123c',height=58); _ub.pack(fill='x',padx=10,pady=(10,4)); _ub.pack_propagate(False)
    tk.Label(_ub,text='USERS & LOGINS',font=('Segoe UI',16,'bold'),bg='#be123c',fg='white').pack(side='left',padx=18,pady=10)
    tk.Label(_ub,text='Create a separate login for every person / place. Only ADMIN sees this tab.',font=('Segoe UI',9),bg='#be123c',fg='#ffe4e6').pack(side='left',padx=4)
    _uform=ttk.Frame(_uf,style='Color.TFrame'); _uform.pack(pady=8)
    ue={}
    for i,(k,l) in enumerate([('username','Username'),('password','Password (blank = keep old)'),('role','Role'),('location','Location / Branch')]):
        ttk.Label(_uform,text=l).grid(row=i,column=0,padx=6,pady=3,sticky='e')
        if k=='role': e=ttk.Combobox(_uform,values=ROLES,state='readonly',width=31); e.set('STORE')
        else: e=ttk.Entry(_uform,width=34,show='*' if k=='password' else '')
        e.grid(row=i,column=1,padx=6,pady=3); ue[k]=e
    ttk.Label(_uform,text='Allowed Tabs').grid(row=4,column=0,padx=6,pady=3,sticky='e')
    _tf=ttk.Frame(_uform); _tf.grid(row=4,column=1,sticky='w',padx=6)
    utabs_lbl=ttk.Label(_tf,text='Role default'); utabs_lbl.pack(side='left'); ttk.Button(_tf,text='CHOOSE TABS',command=pick_user_tabs).pack(side='left',padx=8)
    uactive=tk.IntVar(value=1); ttk.Checkbutton(_uform,text='Account active',variable=uactive).grid(row=5,column=1,sticky='w',padx=6,pady=3)
    _ubt=ttk.Frame(_uf); _ubt.pack(pady=4)
    for t,c,s in [('ADD / SAVE USER',save_user,'Save.TButton'),('CLEAR',clear_user_form,'Color.TButton'),('DELETE SELECTED',delete_user,'Delete.TButton'),('LOGIN HISTORY',show_login_history,'Edit.TButton')]: ttk.Button(_ubt,text=t,command=c,style=s).pack(side='left',padx=4)
    ttk.Label(_uf,text='Roles: VIEW_ALL = see every tab, change nothing | ADMIN = everything | MANAGER = all except Users | STORE = purchase/stock entry | ACCOUNTS = vendors, payments, reports | VIEWER = reports & stock only',font=('Segoe UI',9)).pack(pady=2)
    utv=ttk.Treeview(_uf,columns=('id','username','role','location','tabs','active','last'),show='headings',height=12)
    for k,l,wd in [('id','ID',45),('username','Username',160),('role','Role',100),('location','Location',170),('tabs','Tabs',120),('active','Active',80),('last','Last Login',150)]: utv.heading(k,text=l); utv.column(k,width=wd)
    utv.pack(fill='both',expand=True,padx=8,pady=5); utv.bind('<Double-1>',edit_user)
    refresh_users()
    _old_on_tab=on_tab
    def on_tab(e):
        _old_on_tab(e)
        try:
            if nb.tab(nb.select(),'text')=='Users': refresh_users()
        except Exception: pass

# ----- hide tabs this user may not open -----
_allowed=effective_tabs(SESSION['role'],SESSION['allowed_tabs'])
_orig_select=nb.select
def _safe_select(tab=None):
    if tab is None: return _orig_select()
    try:
        if nb.tab(tab,'state')=='hidden': return
    except Exception: pass
    return _orig_select(tab)
nb.select=_safe_select
if _allowed is not None:
    for _t in nb.tabs():
        if nb.tab(_t,'text') not in _allowed: nb.hide(_t)
    _vis=[t for t in nb.tabs() if nb.tab(t,'state')!='hidden']
    if _vis: _orig_select(_vis[0])
    else: messagebox.showwarning('Access','No tabs are enabled for your login. Ask the Admin.')

# ----- bottom status bar -----
_sb=tk.Frame(root,bg='#123047'); _sb.pack(side='bottom',fill='x',before=nb)
tk.Label(_sb,text=f"👤 {SESSION['user']} ({SESSION['role']})   |   📍 {SESSION['location'] or '-'}   |   🖥 {('Server: '+SERVER_URL) if REMOTE_MODE else 'Local database'}",bg='#123047',fg='white',font=('Segoe UI',9)).pack(side='left',padx=12,pady=5)
for _t,_c in [('LOGOUT',do_logout),('CHANGE PASSWORD',open_change_password)]:
    tk.Button(_sb,text=_t,command=_c,bg='#1e4b68',fg='white',activebackground='#2b6a92',activeforeground='white',bd=0,padx=10,pady=3,font=('Segoe UI',8,'bold')).pack(side='right',padx=6,pady=3)
root.title(root.title()+f"  -  {SESSION['user']} ({SESSION['role']})")
if REMOTE_MODE and SESSION.get('role') in ('VIEWER','VIEW_ALL'):
    tk.Label(root,text='VIEW ONLY login - you can look at the data but cannot change anything',bg='#b91c1c',fg='white',font=('Segoe UI',9,'bold')).pack(side='top',fill='x',before=nb)
if REMOTE_MODE:
    try: _server_call('/ready',{'token':SESSION['token']})     # start-up finished; view-only logins are locked from now on
    except Exception as _e: print('server /ready:',_e)

nb.bind('<<NotebookTabChanged>>',on_tab)
for _t in nb.tabs():
    try:
        if nb.tab(_t,'text') in ('Recipe Master','Sales Entry'): nb.hide(_t)
    except Exception: pass
root.mainloop()
