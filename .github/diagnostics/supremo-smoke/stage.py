"""Standalone public diagnostic stage. No product source/data/credentials."""
import hashlib, json, os, re, shutil, stat, subprocess, tarfile, tempfile, resource, secrets
import urllib.request, urllib.parse
from pathlib import Path

REPO="Kendot1/Supremo_Barbers"
REF="refs/heads/diagnostic/supremo-mounted-barber-r12-once-20261230"
BASE="ab272693f97d7173df41163e17b9f8cc89078731"
INDEX="sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199"
# Distinct exact OCI objects, confirmed from immutable registry manifests.
CHILD="sha256:6e4815b5ff11cda4a541946976a4d75be8ad3aa034198628327e1e251067d79e"
CHILD_SIZE=1644
CHILD_MEDIA="application/vnd.oci.image.manifest.v1+json"
CONFIG="sha256:ea9839df5edff4a638613428d88861363c2c84ee754423040ee89053b899c569"
CONFIG_SIZE=7930
CONFIG_MEDIA="application/vnd.oci.image.config.v1+json"
REGISTRY="https://mcr.microsoft.com/v2/playwright"
IMAGE="mcr.microsoft.com/playwright"
NODE_ARCHIVE="node-v24.24.0-linux-x64.tar.gz"
NODE_SHA="dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937"
NODE_BASE="https://nodejs.org/dist/v24.24.0/"
# Official Node release-keys current primary fingerprints, independently
# reviewed policy anchor. Key identity is validated, signatures must be valid.
SIGNERS=tuple("5BE8A3F6C8A5C01D106C0AD820B1A390B168D356 DD792F5973C6DE52C432CBDAC77ABFA00DDBF2B7 F97B429D4DB00B9643F6A4C645D265CD0412B8B5 890C08DB8579162FEE0DF9DB8BEAB4DFCF555EF4 C82FA3AE1CBEDC6BE46B9360C43CEC45C17AB93C 108F52B48DB57BB0CC439B2997B01419BD92F80A 655F3B5C1FB3FA8D1A0CA6BDE4A7D232B936D2FD A363A499291CBBC940DD62E41F10027AF002F8B0".split())
HERE=".github/diagnostics/supremo-smoke/"
# Exact child/source file hashes inserted at authoring, not self commit ID.
PINS={'driver.mjs': 'f00a09dafd1d90d68c6115eddce4cf11c531d6bb00748dd8e60cdab910a805f7', 'smoke.html': '9ff4648a7793f21e172332c594b53d70bbe1dcf4d3b3acec57b070e247c02c10', 'smoke-contract.mjs': '1a4106ae372e5bca28e3f2091d3b86a31a52cf8799ef38b01555b5fa9fbb7955', 'smoke-pins.json': '643bb5459b98492c9da4cefba7050f484207e559b29de1d984b9087c47b4a6e4', 'mounted-pins.json': 'a018c1398cd0af713358f540ae6aa6febd853d7d4ef3d81c8ffdc971ee41721d', 'mounted-stage.py': '5e3902da921756ab75ff4f6212c9c2776ebf721b83b9b58c396015d08e4c0068', 'mounted.html': '4c082c81f7ad6bc748ff9ff42f535547031889a7510050429e0167c685848e3e', 'mounted-entry.mjs': '903a5200b492060b94125f8db3dd5a11d05b3aafd5b753edeaa91a00bdac1051', 'mounted-mock.mjs': '64d20969d2dc9560633a258b245c1cba5c491ee1b5997c8c47eaad0c4c2048d0', 'mounted-build.mjs': '20bedc2d647da8da062db22e7bccf3c9051323dc8fbc845e31ba107a3e0833c1', 'mounted-driver.mjs': '832674b336afb90f14bc5b062a6fc07bf935b72fcc2c08f40b77b1a3a38f9c74'}
MAX_META=2*1024*1024
MAX_IMAGE_BYTES=3*1024**3
MAX_SAVE=5*1024**3
MAX_CHILD_RECEIPT=8192
# Fixed tokens emitted by the two exact pinned driver sources, not arbitrary
# child text. Unknown stage/reason pairs remain a generic receipt HOLD.
_HOLD_CDP=frozenset("CDP_URL CDP_FRAME CDP_SHAPE CDP_RESPONSE_ID CDP_EVENT_BOUND CDP_STATE CDP_COMMAND_BOUND TARGET_ID SESSION_ID PAGE_NAVIGATE EVALUATE".split())
_HOLD_COMMON={
    "CHILD_PREFLIGHT":frozenset("CHILD_IDENTITY CHILD_SECURITY DOCKER_SOCKET FILE_BOUND HASH_BOUND INTERFACE ADDRESS IP_TOOL_MISSING LOCAL_COMMAND ROUTE_TABLE DEFAULT_ROUTE EXTERNAL_ROUTE".split()),
    "NO_ROUTE":frozenset(),
    "BROWSER_IDENTITY":frozenset("BROWSER_PATH FILE_BOUND HASH_BOUND ELF_AMD64 LOADER_TOOL LOCAL_COMMAND ELF_LOADER ELF_DEPENDENCY".split()),
    "LOCAL_SERVER":frozenset(),
    "BROWSER_LAUNCH":_HOLD_CDP|frozenset(("CDP_VERSION","BROWSER_VERSION")),
    "SANDBOX_PROOF":_HOLD_CDP|frozenset("BROWSER_SANDBOX_STATUS BROWSER_PROC_FILTERS OWNED_BROWSER_EXE RENDERER_MISSING RENDERER_FILTERS FILE_BOUND".split()),
    "OWNED_CLEANUP":_HOLD_CDP|frozenset(("BROWSER_RESIDUAL","CLEANUP_FAILURE")),
}
_HOLD_STANDALONE={
    **_HOLD_COMMON,
    "BROWSER_IDENTITY":_HOLD_COMMON["BROWSER_IDENTITY"]|frozenset(("PAGE_HASH",)),
    "SYNTHETIC_PAGE":_HOLD_CDP|frozenset("PAGE_ORIGIN BEFORE_DOM POINTER_HIT_TARGET AFTER_DOM PAGE_NETWORK BROWSER_PROC_FILTERS OWNED_BROWSER_EXE RENDERER_MISSING RENDERER_FILTERS FILE_BOUND".split()),
}
_HOLD_MOUNTED={
    **_HOLD_COMMON,
    "FIXTURE_BUILD":frozenset("BUILD_EXIT BUILD_MEMBER BUILD_DIR BUILD_BOUND BUILD_OUTPUT FILE_BOUND HASH_BOUND".split()),
    "MOUNTED_APP":_HOLD_CDP|frozenset("MOUNTED_HIT_TARGET FIXTURE_CONTROL CONTEXT APP_ORIGIN FOREIGN_NO_WRITE BUSY_DISABLED DUPLICATE_PRE_WRITE NO_OPTIMISTIC_PRE_ACK NO_OPTIMISTIC_PRE_READ MOUNTED_COUNTS APP_NETWORK MOUNTED_CASES BROWSER_PROC_FILTERS OWNED_BROWSER_EXE RENDERER_MISSING RENDERER_FILTERS FILE_BOUND".split()),
}

class Hold(Exception): pass
def require(ok, reason):
    if not ok: raise Hold(reason)
def sha(data): return "sha256:"+hashlib.sha256(data).hexdigest()
def checked_json(data):
    require(len(data)<=MAX_META,"JSON_BOUND")
    def pairs(v):
        d={}
        for k,x in v:
            require(k not in d,"JSON_DUPLICATE")
            d[k]=x
        return d
    try:return json.loads(data,object_pairs_hook=pairs,parse_constant=lambda x: (_ for _ in ()).throw(Hold("JSON_NONFINITE")))
    except (ValueError,UnicodeError):raise Hold("JSON_INVALID")
def digest(value):return isinstance(value,str) and re.fullmatch(r"sha256:[0-9a-f]{64}",value) is not None
def descriptor(o):
    require(type(o) is dict and digest(o.get("digest")) and type(o.get("size")) is int and 0<o["size"]<=MAX_IMAGE_BYTES,"DESCRIPTOR")
    return o["digest"],o["size"]
def index_child(raw):
    require(sha(raw)==INDEX,"OCI_INDEX_SHA")
    o=checked_json(raw)
    require(o.get("schemaVersion")==2 and o.get("mediaType") in ("application/vnd.oci.image.index.v1+json","application/vnd.docker.distribution.manifest.list.v2+json"),"OCI_INDEX_TYPE")
    require(type(o.get("manifests")) is list and len(o["manifests"])<=16,"OCI_INDEX_COUNT")
    matching=[x for x in o["manifests"] if type(x) is dict and x.get("platform",{}).get("os")=="linux" and x.get("platform",{}).get("architecture")=="amd64"]
    require(len(matching)==1 and matching[0].get("mediaType") in ("application/vnd.oci.image.manifest.v1+json","application/vnd.docker.distribution.manifest.v2+json"),"OCI_PLATFORM")
    selected=descriptor(matching[0])
    require(selected==(CHILD,CHILD_SIZE) and matching[0].get("mediaType")==CHILD_MEDIA,"OCI_CHILD_PIN")
    return selected
def child_closure(raw, child):
    require(child==(CHILD,CHILD_SIZE),"OCI_CHILD_PIN")
    require(sha(raw)==child[0] and len(raw)==child[1],"OCI_CHILD_SHA")
    o=checked_json(raw)
    require(o.get("schemaVersion")==2 and o.get("mediaType")==CHILD_MEDIA,"OCI_CHILD_TYPE")
    c=descriptor(o.get("config"));require(c==(CONFIG,CONFIG_SIZE) and o["config"].get("mediaType")==CONFIG_MEDIA and c[0]!=CHILD,"OCI_CONFIG_PIN")
    require(type(o.get("layers")) is list and 1<=len(o["layers"])<=32,"OCI_LAYERS")
    layers=[descriptor(x) for x in o["layers"]]
    require(all(x.get("mediaType") in ("application/vnd.oci.image.layer.v1.tar+gzip","application/vnd.docker.image.rootfs.diff.tar.gzip") for x in o["layers"]),"OCI_LAYER_TYPE")
    require(len({d for d,_ in layers})==len(layers) and sum(n for _,n in layers)<=MAX_IMAGE_BYTES,"OCI_LAYER_BOUND")
    return c,layers
def config_diff(raw,c,layers):
    require(c==(CONFIG,CONFIG_SIZE) and c[0]!=CHILD,"OCI_CONFIG_PIN")
    require(sha(raw)==c[0] and len(raw)==c[1],"OCI_CONFIG_SHA")
    o=checked_json(raw);ids=o.get("rootfs",{}).get("diff_ids")
    require(o.get("os")=="linux" and o.get("architecture")=="amd64" and type(ids) is list and len(ids)==len(layers) and all(digest(x) for x in ids),"OCI_CONFIG_PLATFORM")
    return ids
def event_guard(event,env):
    require(all(env.get(k)==v for k,v in {"GITHUB_REPOSITORY":REPO,"GITHUB_REF":REF,"GITHUB_RUN_ATTEMPT":"1","RUNNER_OS":"Linux","RUNNER_ARCH":"X64","ImageOS":"ubuntu24"}.items()),"EVENT_ENV")
    commit=env.get("GITHUB_SHA","")
    require(re.fullmatch(r"[0-9a-f]{40}",commit) is not None,"EVENT_SHA")
    require(event.get("ref")==REF and event.get("after")==commit and event.get("head_commit",{}).get("id")==commit and event.get("created") is True and event.get("deleted") is False and event.get("forced") is False and event.get("before")=="0"*40 and event.get("repository",{}).get("full_name")==REPO and event.get("repository",{}).get("private") is False,"EVENT_PAYLOAD")
    return commit
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): raise Hold("UNEXPECTED_REDIRECT")
def fetch(url,limit,source=None,accept=None):
    # No arbitrary URLs or auth headers; callers use only exact official paths.
    parsed=urllib.parse.urlsplit(url)
    require(parsed.scheme=="https" and parsed.hostname in {"raw.githubusercontent.com","api.github.com","mcr.microsoft.com","nodejs.org","registry.npmjs.org"} and parsed.username is None and parsed.password is None and not parsed.fragment and not parsed.query,"DOWNLOAD_URL")
    op=urllib.request.build_opener(NoRedirect())
    try:
        req=urllib.request.Request(url,headers={"Accept":accept or "*/*","User-Agent":"Standalone-Synthetic-Smoke"})
        with op.open(req,timeout=20) as r:
            require(r.status==200 and r.geturl()==url,"HTTP_STATUS")
            length=r.headers.get("Content-Length")
            require(length is None or (length.isdigit() and int(length)<=limit),"DOWNLOAD_LENGTH")
            if source is None:
                b=r.read(limit+1);require(len(b)<=limit,"DOWNLOAD_BOUND");return b
            total=0
            with source.open("xb") as f:
                while True:
                    b=r.read(min(65536,limit-total+1))
                    if not b:break
                    total+=len(b);require(total<=limit,"DOWNLOAD_BOUND");f.write(b)
    except Hold:raise
    except Exception:raise Hold("HTTPS_METADATA_OR_CONTENT_UNAVAILABLE")

def run(args,sec=20,capture=False,file_limit=None,child_receipt=False):
    # Default transport remains exit-zero-only. The bounded binary receipt
    # exception is exclusively for either exact owned docker start -a call.
    if child_receipt:
        require(capture is True and file_limit is None and type(args) is list and len(args)==4 and args[:3]==["docker","start","-a"] and isinstance(args[3],str) and re.fullmatch(r"[0-9a-f]{64}",args[3]) is not None and type(sec) is int and sec in (90,180),"COMMAND_RECEIPT_MODE")
    # No inherited auth/runner env. Bounded file-backed capture avoids PIPE
    # accumulation. Never copy raw command output to public log.
    cap=MAX_CHILD_RECEIPT if child_receipt else MAX_META
    limit=file_limit or cap
    def setup():
        resource.setrlimit(resource.RLIMIT_FSIZE,(limit,limit))
    try:
        if capture:
            with tempfile.TemporaryFile() as out:
                proc=subprocess.run(args,stdin=subprocess.DEVNULL,stdout=out,stderr=subprocess.DEVNULL,timeout=sec,check=False,preexec_fn=setup)
                if child_receipt:
                    require(type(proc.returncode) is int and proc.returncode in (0,2),"COMMAND_FAILED")
                else:
                    require(proc.returncode==0,"COMMAND_FAILED")
                out.seek(0);data=out.read(cap+1);require(len(data)<=cap,"COMMAND_BOUND")
                return (proc.returncode,data) if child_receipt else data
        proc=subprocess.run(args,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=sec,check=False,preexec_fn=setup)
        require(proc.returncode==0,"COMMAND_FAILED")
    except Hold:raise
    except Exception:raise Hold("COMMAND_BLOCKED")
def child_hold_reason(payload,mounted):
    # Only called after an attached command exits exactly 2 and the owned
    # inspected container is positively exited with that same exit code.
    require(type(mounted) is bool and type(payload) is dict and payload.get("status")=="HOLD" and payload.get("actualApp") is False,"CHILD_HOLD_RECEIPT")
    prefix="MOUNTED" if mounted else "CHILD"
    # Exact outer driver catch fallback has no claimed browser/reason fields.
    if set(payload)=={"status","stage","actualApp"} and payload.get("stage")=="DRIVER":
        return prefix+"_DRIVER_HOLD"
    require(set(payload)=={"status","stage","reason","actualBrowser","actualApp"} and type(payload["actualBrowser"]) is bool,"CHILD_HOLD_RECEIPT")
    stages=_HOLD_MOUNTED if mounted else _HOLD_STANDALONE
    stage,reason=payload["stage"],payload["reason"]
    require(type(stage) is str and type(reason) is str and stage in stages and (reason=="UNEXPECTED_OR_RUNTIME_HOLD" or reason in stages[stage]),"CHILD_HOLD_RECEIPT")
    return prefix+"_"+stage+"_"+reason
def host_tools():
    for x in ("docker","gpg","gpgv"):
        require(shutil.which(x) is not None,"HOST_TOOL_MISSING")
    require(run(["docker","context","show"],capture=True).strip()==b"default","DOCKER_CONTEXT")
    context=checked_json(run(["docker","context","inspect","default"],capture=True))
    require(len(context)==1 and context[0].get("Endpoints",{}).get("docker",{}).get("Host")=="unix:///var/run/docker.sock","DOCKER_ENDPOINT")
def verify_node(stage):
    keys=stage/"gnupg";keys.mkdir(mode=0o700)
    for fpr in SIGNERS:
        k=stage/(fpr+".asc")
        fetch("https://raw.githubusercontent.com/nodejs/release-keys/main/keys/"+fpr+".asc",32768,k)
        data=run(["gpg","--homedir",str(keys),"--batch","--with-colons","--show-keys",str(k)],capture=True)
        lines=data.decode("ascii",errors="strict").splitlines()
        prim=next((lines[i+1].split(":")[9] for i,l in enumerate(lines[:-1]) if l.startswith("pub:") and lines[i+1].startswith("fpr:")),None)
        require(prim==fpr and sum(l.startswith("pub:") for l in lines)==1,"NODE_KEY_FINGERPRINT")
        run(["gpg","--homedir",str(keys),"--batch","--import",str(k)])
    sums=stage/"SHASUMS256.txt";sig=stage/"SHASUMS256.txt.sig"
    fetch(NODE_BASE+sums.name,65536,sums);fetch(NODE_BASE+sig.name,65536,sig)
    out=run(["gpg","--homedir",str(keys),"--batch","--no-auto-key-retrieve","--status-fd","1","--verify",str(sig),str(sums)],capture=True).decode("ascii",errors="strict")
    valid=[l.split() for l in out.splitlines() if l.startswith("[GNUPG:] VALIDSIG ")]
    require(len(valid)==1 and (valid[0][2] in SIGNERS or valid[0][-1] in SIGNERS) and not re.search(r"\[GNUPG:\] (?:BADSIG|ERRSIG|REVKEYSIG|EXPKEYSIG|EXPSIG|KEYEXPIRED)",out),"NODE_SIGNATURE")
    matches=[l.split()[0] for l in sums.read_text().splitlines() if len(l.split())==2 and l.split()[1]==NODE_ARCHIVE]
    require(matches==[NODE_SHA],"NODE_SIGNED_SHA")
    archive=stage/NODE_ARCHIVE;fetch(NODE_BASE+NODE_ARCHIVE,100*1024**2,archive)
    require(hashlib.file_digest(archive.open("rb"),"sha256").hexdigest()==NODE_SHA,"NODE_ARCHIVE_SHA")
    # Only stage exact regular executable; never extract directory tree, links or scripts.
    wanted="node-v24.24.0-linux-x64/bin/node"; seen=set(); total=0; found=0
    outpath=stage/"input"/"node"
    with tarfile.open(archive,"r:gz") as t:
        for m in t:
            n=m.name;require(n not in seen and not n.startswith("/") and ".." not in Path(n).parts,"NODE_TAR_PATH")
            seen.add(n);total+=max(m.size,0)
            require(len(seen)<=20000 and total<=512*1024**2,"NODE_TAR_BOUND")
            if n==wanted:
                require(m.isfile() and 0<m.size<=150*1024**2,"NODE_EXEC_MEMBER")
                with t.extractfile(m) as src,outpath.open("xb") as dest:shutil.copyfileobj(src,dest,65536)
                require(outpath.stat().st_size==m.size,"NODE_EXEC_LENGTH");found+=1
    require(found==1,"NODE_EXEC_MISSING");outpath.chmod(0o555)
    return hashlib.file_digest(outpath.open("rb"),"sha256").hexdigest()
def save_closure(archive,descriptors):
    want={d.split(":")[1]:n for d,n in descriptors};seen=set();found=set()
    with tarfile.open(archive,"r:") as t:
        for m in t:
            name=m.name
            require(name not in seen and not name.startswith("/") and ".." not in Path(name).parts and (m.isfile() or m.isdir()),"IMAGE_SAVE_MEMBER")
            seen.add(name);require(len(seen)<=1024,"IMAGE_SAVE_COUNT")
            if name.startswith("blobs/sha256/") and name.split("/")[-1] in want:
                h=name.split("/")[-1];require(m.isfile() and m.size==want[h],"IMAGE_SAVE_SIZE")
                with t.extractfile(m) as src: require(hashlib.file_digest(src,"sha256").hexdigest()==h,"IMAGE_SAVE_DIGEST")
                found.add(h)
    require(found==set(want),"IMAGE_COMPRESSED_CLOSURE_MISSING")
def inspect_image(image,child,ids):
    rows=checked_json(run(["docker","image","inspect",image],capture=True))
    require(len(rows)==1,"IMAGE_INSPECT")
    o=rows[0];desc=o.get("Descriptor") or {}
    require(o.get("Os")=="linux" and o.get("Architecture")=="amd64" and image in o.get("RepoDigests",[]) and o.get("RootFS",{}).get("Layers")==ids and (o.get("Id")==CONFIG or desc.get("digest")==child[0]),"IMAGE_IDENTITY")
def inspect_child(cid,inputdir,owned_name,nonce):
    rows=checked_json(run(["docker","container","inspect",cid],capture=True));require(len(rows)==1,"CHILD_INSPECT")
    o=rows[0];h=o["HostConfig"];c=o["Config"]
    require(o["Name"]=="/"+owned_name and c.get("Labels",{}).get("supremo.synthetic-owner")==nonce and o["Id"]==cid and o["State"]["Status"]=="created" and h["NetworkMode"]=="none" and h["ReadonlyRootfs"] is True and h["Privileged"] is False and h.get("PidMode","") in ("","private") and h.get("IpcMode","")=="private" and h.get("CapDrop")==["ALL"] and not h.get("CapAdd") and not h.get("Devices") and not h.get("PortBindings") and not h.get("PublishAllPorts") and h.get("SecurityOpt") in (["no-new-privileges:true"],["no-new-privileges=true"]) and c["User"]=="1000:1000","CHILD_CONFIG")
    mounts=o.get("Mounts",[])
    binds=[m for m in mounts if m.get("Type")=="bind"]
    require(len(binds)==1 and binds[0].get("Source")==str(inputdir) and binds[0].get("Destination")=="/smoke-input" and binds[0].get("RW") is False and all(m.get("Type") in ("bind","tmpfs") for m in mounts),"CHILD_MOUNTS")
    require(not h.get("VolumesFrom") and not h.get("Links") and not h.get("ExtraHosts") and not h.get("DeviceRequests") and not h.get("Dns"),"CHILD_EXTRA")
def container_inventory():
    # Only a successful, fully parsed inventory can establish absence. An
    # inaccessible daemon, failed CLI, malformed row or ambiguous name is HOLD.
    try:
        data=run(["docker","ps","-a","--no-trunc","--format","{{.ID}}\t{{.Names}}"],capture=True)
        rows={};ids=set()
        for line in data.decode("ascii",errors="strict").splitlines():
            parts=line.split("\t")
            require(len(parts)==2,"CHILD_INVENTORY")
            cid,name=parts
            require(re.fullmatch(r"[0-9a-f]{64}",cid) is not None and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*",name) is not None and name not in rows and cid not in ids,"CHILD_INVENTORY")
            rows[name]=cid;ids.add(cid)
        return rows
    except Hold:raise
    except Exception:raise Hold("CHILD_INVENTORY")
def owned_inspect(cid,name,nonce,image):
    rows=checked_json(run(["docker","container","inspect",cid],capture=True))
    require(type(rows) is list and len(rows)==1 and type(rows[0]) is dict,"CHILD_OWNERSHIP")
    o=rows[0]
    require(o.get("Name")=="/"+name and o.get("Id")==cid
            and o.get("Config",{}).get("Labels",{}).get("supremo.synthetic-owner")==nonce
            and o.get("Config",{}).get("Image")==image,"CHILD_OWNERSHIP")
    return o
def owned_lookup(name,nonce,image,expected_id=None):
    inventory=container_inventory()
    cid=inventory.get(name)
    if cid is None:
        require(expected_id is None or expected_id not in inventory.values(),"CHILD_OWNERSHIP")
        return None
    require(expected_id is None or cid==expected_id,"CHILD_OWNERSHIP")
    owned_inspect(cid,name,nonce,image)
    return cid
def require_owned_exit(cid,name,nonce,image,expected_exit=0):
    require(type(expected_exit) is int and expected_exit in (0,2),"CHILD_EXIT_STATE")
    state=owned_inspect(cid,name,nonce,image).get("State")
    require(type(state) is dict and state.get("Status")=="exited" and state.get("Running") is False and state.get("Restarting") is False and state.get("Dead") is False and state.get("OOMKilled") is False and state.get("Error")=="" and type(state.get("ExitCode")) is int and state["ExitCode"]==expected_exit,"CHILD_EXIT_STATE")
def owned_cleanup(name,nonce,image,expected_id=None):
    owned=owned_lookup(name,nonce,image,expected_id)
    if owned is None:return "ABSENT"
    run(["docker","rm","-f",owned],sec=15)
    inventory=container_inventory()
    require(name not in inventory and owned not in inventory.values(),"CHILD_CLEANUP")
    return "REMOVED"
def cleanup_after_attempt(name,nonce,image,cid,create_complete,result_present):
    try:
        clean=owned_cleanup(name,nonce,image,cid if create_complete else None)
        # A lost create acknowledgement cannot prove no late child.
        # Perform one positively owned cleanup if found, but never report
        # cleanup verified for ambiguous create completion.
        require(create_complete,"CHILD_CREATE_COMPLETION_UNPROVEN")
        require(clean in ("ABSENT","REMOVED"),"CHILD_CLEANUP")
        if result_present:require(clean=="REMOVED","CHILD_CLEANUP")
        return True
    except Exception:
        raise Hold("CHILD_CLEANUP_UNPROVEN")
def main():
    stage_name="PRECHECK";cid=None;result=None;native_attempted=False;cleanup_verified=False;create_complete=False;smoke_passed=False;mounted_attempted=False;smoke_cleanup_verified=False;exit_observed=False
    try:
        require(set(os.environ)<=set(("PATH","HOME","TMPDIR","LANG","TZ","GITHUB_REPOSITORY","GITHUB_REF","GITHUB_SHA","GITHUB_RUN_ATTEMPT","GITHUB_EVENT_PATH","RUNNER_OS","RUNNER_ARCH","ImageOS")),"HOST_ENV")
        eventpath=Path(os.environ["GITHUB_EVENT_PATH"]);require(eventpath.stat().st_size<=MAX_META,"EVENT_SIZE")
        commit=event_guard(checked_json(eventpath.read_bytes()),os.environ)
        stage_name="PUBLIC_COMMIT_PARENT"
        cm=checked_json(fetch("https://api.github.com/repos/"+REPO+"/git/commits/"+commit,MAX_META,accept="application/vnd.github+json"))
        require(cm.get("sha")==commit and type(cm.get("parents")) is list and len(cm["parents"])==1 and cm["parents"][0].get("sha")==BASE,"COMMIT_PARENT")
        host_tools()
        require(shutil.disk_usage(os.environ["TMPDIR"]).free>8*1024**3,"DISK_BOUND")
        with tempfile.TemporaryDirectory(prefix="supremo-smoke-",dir=os.environ["TMPDIR"]) as tmp:
            stage=Path(tmp);inp=stage/"input";inp.mkdir(mode=0o755);inp.chmod(0o755);stage_name="SOURCE_PINS"
            for name,expected in PINS.items():
                p=inp/name;fetch("https://raw.githubusercontent.com/"+REPO+"/"+commit+"/"+HERE+name,262144,p)
                require(hashlib.file_digest(p.open("rb"),"sha256").hexdigest()==expected,"SOURCE_SHA");p.chmod(0o444)
            stage_name="OCI_METADATA"
            accept="application/vnd.oci.image.index.v1+json,application/vnd.docker.distribution.manifest.list.v2+json"
            raw=fetch(REGISTRY+"/manifests/v1.66.1-noble",MAX_META,accept=accept)
            child=index_child(raw)
            manifest=fetch(REGISTRY+"/manifests/"+child[0],MAX_META,accept="application/vnd.oci.image.manifest.v1+json,application/vnd.docker.distribution.manifest.v2+json")
            c,layers=child_closure(manifest,child)
            config=fetch(REGISTRY+"/blobs/"+c[0],MAX_META);ids=config_diff(config,c,layers)
            stage_name="NODE_IDENTITY";nodehash=verify_node(stage)
            stage_name="IMAGE_PULL";image=IMAGE+"@"+child[0];run(["docker","pull","--platform","linux/amd64",image],sec=240)
            inspect_image(image,child,ids)
            stage_name="IMAGE_CLOSURE";saved=stage/"image.tar"
            run(["docker","image","save","--output",str(saved),image],sec=240,file_limit=MAX_SAVE)
            require(saved.stat().st_size<=MAX_SAVE,"IMAGE_SAVE_BOUND")
            save_closure(saved,[child,c,*layers]);saved.unlink()
            # Input directory reachable by unprivileged uid only through this
            # exact read-only bind. No home, token, .git or checkout.
            stage_name="CHILD_CREATE"
            nonce=secrets.token_hex(12);name="supremo-smoke-"+nonce
            cmd=["docker","create","--name",name,"--label","supremo.synthetic-owner="+nonce,"--pull","never","--platform","linux/amd64","--network","none","--read-only","--cap-drop","ALL","--security-opt","no-new-privileges:true","--ipc","private","--user","1000:1000","--pids-limit","256","--memory","2g","--cpus","2","--shm-size","256m","--tmpfs","/tmp:rw,nosuid,nodev,size=512m,mode=1777","--mount","type=bind,src="+str(inp)+",dst=/smoke-input,readonly","--entrypoint","/usr/bin/env",image,"-i","HOME=/tmp/smoke-home","TMPDIR=/tmp/smoke-tmp","PATH=/usr/bin:/bin","LANG=C.UTF-8","TZ=UTC","/smoke-input/node","/smoke-input/driver.mjs"]
            try:
                cid=run(cmd,capture=True).decode("ascii").strip()
                require(re.fullmatch(r"[0-9a-f]{64}",cid) is not None,"CHILD_ID")
                create_complete=True
                require(owned_lookup(name,nonce,image,cid)==cid,"CHILD_OWNERSHIP")
                inspect_child(cid,inp,name,nonce);stage_name="CHILD_SMOKE";native_attempted=True
                childrc,childout=run(["docker","start","-a",cid],sec=90,capture=True,child_receipt=True)
                if childrc==2:require_owned_exit(cid,name,nonce,image,expected_exit=2)
                else:require_owned_exit(cid,name,nonce,image)
                exit_observed=True
                payload=checked_json(childout)
                if childrc==2:raise Hold(child_hold_reason(payload,False))
                require(childrc==0 and type(payload) is dict,"CHILD_RECEIPT")
                require(payload.get("status")=="SYNTHETIC_NATIVE_SMOKE_PASS" and payload.get("actualBrowser") is True and payload.get("actualApp") is False and payload.get("nodeExecutableSHA256")==nodehash and payload.get("sandboxPositive") is True and payload.get("noRouteCanaries") is True and payload.get("loopbackPageOnly") is True and payload.get("buttonCount")==1 and payload.get("ownedBrowserExited") is True and re.fullmatch(r"[0-9a-f]{64}",payload.get("browserExecutableSHA256","")) is not None,"CHILD_RECEIPT")
                result={"schema":"supremo-hosted-standalone-smoke-r1","status":"SYNTHETIC_NATIVE_SMOKE_PASS","imageChild":child[0],"nodeExecutableSHA256":nodehash,"browserExecutableSHA256":payload["browserExecutableSHA256"],"actualBrowser":True,"actualApp":False,"nativeBookingE2E":False}
            finally:
                # Even create failure may have left a new named container.
                # Never remove based solely on an unverified returned ID.
                cleanup_verified=cleanup_after_attempt(name,nonce,image,cid,create_complete,result is not None or exit_observed)
                smoke_cleanup_verified=cleanup_verified
            require(result is not None and cleanup_verified,"SMOKE_REQUIRED")
            smoke=result;result=None;smoke_passed=True;smoke_cleanup_verified=True
            stage_name="MOUNTED_METADATA_AND_PACKAGES"
            # Exact pinned private fixture implementation; no app/package code
            # executed during online acquisition. This file was hashed in PINS.
            exec(compile((inp/"mounted-stage.py").read_bytes(),"<mounted-stage>","exec"),globals())
            mounted=stage_mounted_inputs(stage,inp,commit)
            require(mounted["pathCount"]==49 and mounted["digestCount"]==48,"MOUNTED_CLOSURE")
            inspect_image(image,child,ids)
            # No fallback or prior child reuse: re-prove exact native isolation
            # inside a second owned, network-none child for the actual mount.
            stage_name="MOUNTED_CREATE";cid=None;cleanup_verified=False;create_complete=False;exit_observed=False
            nonce=secrets.token_hex(12);name="supremo-mounted-"+nonce
            cmd=[ "docker","create","--name",name,"--label","supremo.synthetic-owner="+nonce,"--pull","never","--platform","linux/amd64","--network","none","--read-only","--cap-drop","ALL","--security-opt","no-new-privileges:true","--ipc","private","--user","1000:1000","--pids-limit","256","--memory","2g","--cpus","2","--shm-size","256m","--tmpfs","/tmp:rw,nosuid,nodev,size=512m,mode=1777","--mount","type=bind,src="+str(inp)+",dst=/smoke-input,readonly","--entrypoint","/usr/bin/env",image,"-i","HOME=/tmp/smoke-home","TMPDIR=/tmp/smoke-tmp","PATH=/usr/bin:/bin","LANG=C.UTF-8","TZ=UTC","/smoke-input/node","/smoke-input/mounted-driver.mjs"]
            try:
                cid=run(cmd,capture=True).decode("ascii").strip()
                require(re.fullmatch(r"[0-9a-f]{64}",cid) is not None,"CHILD_ID")
                create_complete=True
                require(owned_lookup(name,nonce,image,cid)==cid,"CHILD_OWNERSHIP")
                inspect_child(cid,inp,name,nonce);stage_name="MOUNTED_NATIVE";native_attempted=True;mounted_attempted=True
                childrc,childout=run(["docker","start","-a",cid],sec=180,capture=True,child_receipt=True)
                if childrc==2:require_owned_exit(cid,name,nonce,image,expected_exit=2)
                else:require_owned_exit(cid,name,nonce,image)
                exit_observed=True
                payload=checked_json(childout)
                if childrc==2:raise Hold(child_hold_reason(payload,True))
                require(childrc==0 and type(payload) is dict,"MOUNTED_RECEIPT")
                require(payload.get("status")=="SYNTHETIC_MOUNTED_BARBER_PASS" and payload.get("actualBrowser") is True and payload.get("actualAppProjection") is True and payload.get("actualAppData") is False and payload.get("nodeExecutableSHA256")==nodehash and payload.get("browserExecutableSHA256")==smoke["browserExecutableSHA256"] and payload.get("sandboxPositive") is True and payload.get("noRouteCanaries") is True and payload.get("loopbackPageOnly") is True and payload.get("ownedBrowserExited") is True and re.fullmatch(r"[0-9a-f]{64}",payload.get("bundleSHA256","")) is not None,"MOUNTED_RECEIPT")
                require(payload.get("caseResults")==[{"case":"pending_to_confirmed","writes":1,"ackBeforeRead":True,"paymentUnchanged":True},{"case":"confirmed_to_completed","writes":2,"ackBeforeRead":True,"paymentUnchanged":True},{"case":"foreign_displayed_no_write","writes":0}],"MOUNTED_CASES")
                result={"schema":"supremo-hosted-mounted-barber-r1","status":"SYNTHETIC_MOUNTED_BARBER_PASS","imageChild":child[0],"nodeExecutableSHA256":nodehash,"browserExecutableSHA256":payload["browserExecutableSHA256"],"actualBrowser":True,"actualAppProjection":True,"actualAppData":False,"nativeBookingE2E":False,"actualAPITransport":False,"bundleSHA256":payload["bundleSHA256"],"caseResults":payload["caseResults"],"packageEvidence":mounted,"standaloneSmokePassed":True}
            finally:
                cleanup_verified=cleanup_after_attempt(name,nonce,image,cid,create_complete,result is not None or exit_observed)

        require(result is not None and cleanup_verified,"NO_RECEIPT");result["ownedChildRemoved"]=True
        print(json.dumps(result,separators=(",",":")))
        return 0
    except Hold as e:
        print(json.dumps({"schema":"supremo-hosted-mounted-barber-r1","status":"HOLD","stage":stage_name,"reason":str(e),"nativeStartAttempted":native_attempted,"standaloneSmokePassed":smoke_passed,"mountedStartAttempted":mounted_attempted,"ownedChildCleanupVerified":cleanup_verified,"standaloneChildCleanupVerified":smoke_cleanup_verified,"mountedChildCleanupVerified":cleanup_verified if mounted_attempted else False,"actualAppData":False,"mountedAcceptance":False,"nativeBookingE2E":False},separators=(",",":")))
        return 2
    except Exception:
        print(json.dumps({"schema":"supremo-hosted-mounted-barber-r1","status":"HOLD","stage":stage_name,"reason":"UNEXPECTED","nativeStartAttempted":native_attempted,"standaloneSmokePassed":smoke_passed,"mountedStartAttempted":mounted_attempted,"ownedChildCleanupVerified":cleanup_verified,"standaloneChildCleanupVerified":smoke_cleanup_verified,"mountedChildCleanupVerified":cleanup_verified if mounted_attempted else False,"actualAppData":False,"mountedAcceptance":False,"nativeBookingE2E":False},separators=(",",":")))
        return 2
if __name__=="__main__":raise SystemExit(main())
