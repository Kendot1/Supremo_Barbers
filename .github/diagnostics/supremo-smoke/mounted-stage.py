"""Pure definitions for reviewed private combined host stage. Invoked only
after the standalone native child has positively exited and been removed."""
import base64,time
def git_blob(b):
    return hashlib.sha1(b"blob "+str(len(b)).encode()+b"\0"+b).hexdigest()
def valid_pkg_path(path):
    return type(path) is str and 0<len(path)<256 and re.fullmatch(r"node_modules/(?:@[a-z0-9][a-z0-9_.-]*/)?[a-z0-9][a-z0-9_.-]*(?:/node_modules/(?:@[a-z0-9][a-z0-9_.-]*/)?[a-z0-9][a-z0-9_.-]*)*",path) is not None
def archive_member(name,root):
    require(type(name) is str and len(name)<=512 and not name.startswith("/") and "\\" not in name and all(32<=ord(c)<127 for c in name),"PACKAGE_MEMBER_PATH")
    parts=name.split("/")
    require(parts[0]==root and all(p not in ("",".","..") for p in parts),"PACKAGE_MEMBER_PATH")
    require("node_modules" not in parts[1:],"PACKAGE_MEMBER_PATH")
    return parts[1:]
def mkdir_public(path):
    # Input contains only public fixture/package data. umask 077 would make
    # bind source unreadable to the distinct nonroot container uid.
    path.mkdir(parents=True,exist_ok=True,mode=0o755);path.chmod(0o755)
def write_public(path,b,executable=False):
    for parent in [path.parent]:
        mkdir_public(parent)
    with path.open("xb") as out:out.write(b)
    path.chmod(0o555 if executable else 0o444)
def verify_lock_row(path,row,locked):
    require(valid_pkg_path(path) and type(row) is dict and row.get("path")==path and type(locked) is dict,"PACKAGE_LOCK_ROW")
    require(all(row.get(k)==locked.get(k) for k in ("version","resolved","integrity")),"PACKAGE_LOCK_MISMATCH")
    require(type(row.get("version")) is str and re.fullmatch(r"sha512-[A-Za-z0-9+/]{86}==",row.get("integrity","")) is not None,"PACKAGE_SRI")
    u=urllib.parse.urlsplit(row["resolved"]);require(u.scheme=="https" and u.hostname=="registry.npmjs.org" and u.port is None and u.username is None and u.password is None and not u.query and not u.fragment and u.path.endswith(".tgz") and not any(x in ("",".","..") for x in u.path.split("/")[1:]),"PACKAGE_URL")
    require(bool(row.get("hasInstallScript"))==bool(locked.get("hasInstallScript")) and all(row.get(k)==locked.get(k) for k in ("os","cpu","libc")),"PACKAGE_LOCK_PLATFORM")
    require(not row.get("hasInstallScript") or path=="node_modules/esbuild","PACKAGE_LIFECYCLE")
    return base64.b64decode(row["integrity"][7:],validate=True)
def verify_mount_metadata(pins,lock):
    require(pins.get("head")==BASE and pins.get("packageCount")==49 and pins.get("uniqueIntegrity")==48,"MOUNT_PINS")
    rows=pins.get("lockRows");edges=pins.get("lockEdges");require(type(rows) is list and len(rows)==49 and type(edges) is list and len(edges)==98,"MOUNT_CLOSURE")
    require(type(lock) is dict and lock.get("lockfileVersion")==3 and type(lock.get("packages")) is dict,"LOCK_FORMAT")
    pkgs=lock["packages"];obs={}
    for row in rows:
        path=row.get("path");require(path not in obs,"PACKAGE_DUPLICATE")
        obs[path]=verify_lock_row(path,row,pkgs.get(path))
    require(len(set(obs.values()))==48 and "node_modules/@rollup/rollup-linux-x64-musl" not in obs and "node_modules/@rollup/rollup-linux-x64-gnu" in obs and "node_modules/@esbuild/linux-x64" in obs,"PACKAGE_PLATFORM")
    for e in edges:
        require(e.get("path") in obs and e.get("dest") in obs and e.get("version")==pkgs[e["dest"]]["version"],"PACKAGE_EDGE")
        key={"required":"dependencies","optional":"optionalDependencies","peer":"peerDependencies"}.get(e.get("kind"))
        require(key is not None and pkgs[e["path"]].get(key,{}).get(e.get("name"))==e.get("range"),"PACKAGE_EDGE")
    return obs
def extract_package(archive,target,row,counters):
    path=row["path"];name=path.split("node_modules/")[-1];root="estree" if name=="@types/estree" else "package"
    mkdir_public(target);seen=set();package_meta=None
    try:
        with tarfile.open(archive,"r:gz") as tar:
            for m in tar:
                parts=archive_member(m.name,root);key="/".join(parts).casefold()
                require(key not in seen and (m.isfile() or m.isdir()) and not m.issparse() and not (m.mode&0o7000),"PACKAGE_MEMBER_TYPE")
                seen.add(key);counters["members"]+=1;require(counters["members"]<=20000,"PACKAGE_MEMBER_COUNT")
                if not parts:require(m.isdir(),"PACKAGE_ROOT");continue
                dest=target.joinpath(*parts)
                if m.isdir():
                    mkdir_public(dest);continue
                require(0<=m.size<=32*1024*1024,"PACKAGE_MEMBER_SIZE")
                counters["expanded"]+=m.size;require(counters["expanded"]<=268435456,"PACKAGE_EXPANDED_BOUND")
                for i in range(1,len(parts)):mkdir_public(target.joinpath(*parts[:i]))
                with tar.extractfile(m) as src:
                    b=src.read(m.size+1);require(len(b)==m.size,"PACKAGE_MEMBER_LENGTH")
                write_public(dest,b,path=="node_modules/@esbuild/linux-x64" and parts==["bin","esbuild"])
                if parts==["package.json"]:package_meta=checked_json(b)
    except Hold:raise
    except Exception:raise Hold("PACKAGE_ARCHIVE_INVALID")
    require(type(package_meta) is dict and package_meta.get("name")==name and package_meta.get("version")==row["version"],"PACKAGE_IDENTITY")
def stage_mounted_inputs(stage,inp,commit):
    pins=checked_json((inp/"mounted-pins.json").read_bytes())
    require(len(pins["allContractPins"])==22 and len(pins["realSources"])==19,"MOUNT_SOURCE_COUNT")
    require(pins["allContractPins"]["package-lock.json"]=="4336d78f321d5ffba3e9a11cfb0fed65ea3a5151","LOCK_PIN")
    lockraw=fetch("https://raw.githubusercontent.com/"+REPO+"/"+BASE+"/SupremoBarbers/package-lock.json",MAX_META)
    require(git_blob(lockraw)==pins["allContractPins"]["package-lock.json"],"LOCK_SHA")
    obs=verify_mount_metadata(pins,checked_json(lockraw))
    appmeta=fetch("https://raw.githubusercontent.com/"+REPO+"/"+BASE+"/SupremoBarbers/package.json",MAX_META)
    require(git_blob(appmeta)==pins["allContractPins"]["package.json"],"PACKAGE_JSON_SHA")
    work=inp/"mounted-work";mkdir_public(work)
    for name,expected in pins["realSources"].items():
        require(re.fullmatch(r"(?:src/[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*\.(?:ts|tsx)|supabase/functions/server/appointmentRules\.ts)",name) is not None and expected==pins["allContractPins"].get(name),"MOUNT_SOURCE_PATH")
        data=fetch("https://raw.githubusercontent.com/"+REPO+"/"+BASE+"/SupremoBarbers/"+name,MAX_META)
        require(git_blob(data)==expected,"MOUNT_SOURCE_SHA")
        for i in range(1,len(Path(name).parts)):mkdir_public(work.joinpath(*Path(name).parts[:i]))
        write_public(work/name,data)
    for name,data in pins["stubs"].items():
        require(re.fullmatch(r"src/[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*\.(?:ts|tsx)",name) is not None and name not in pins["realSources"],"STUB_PATH")
        for i in range(1,len(Path(name).parts)):mkdir_public(work.joinpath(*Path(name).parts[:i]))
        write_public(work/name,data.encode())
    for name in ("mounted.html","mounted-mock.mjs","mounted-entry.mjs","mounted-build.mjs"):
        write_public(work/name,(inp/name).read_bytes())
    write_public(work/"package.json",b'{"type":"module","private":true}')
    mkdir_public(work/"node_modules")
    downloads=stage/"pkg";downloads.mkdir();actual={};compressed=0;counters={"expanded":0,"members":0}
    deadline=time.monotonic()+240
    for row in pins["lockRows"]:
        require(time.monotonic()<deadline,"PACKAGE_TIME_BOUND")
        path=row["path"];expected=obs[path];key=expected.hex()
        archive=downloads/key
        if key not in actual:
            fetch(row["resolved"],67108864,archive)
            compressed+=archive.stat().st_size;require(compressed<=268435456,"PACKAGE_COMPRESSED_BOUND")
            require(hashlib.file_digest(archive.open("rb"),"sha512").digest()==expected,"PACKAGE_SRI_MISMATCH")
            actual[key]=True
        require(time.monotonic()<deadline,"PACKAGE_TIME_BOUND")
        # Package dependency paths are pre-pinned and ordinary. Every parent
        # exists solely in this fresh private tree; no links ever extracted.
        parts=Path(path).parts
        for i in range(1,len(parts)):mkdir_public(work.joinpath(*parts[:i]))
        extract_package(archive,work/path,row,counters)
    require(len(actual)==48,"PACKAGE_ACQUISITION_COUNT")
    return {"pathCount":49,"digestCount":48,"compressedBytes":compressed,"expandedBytes":counters["expanded"],"members":counters["members"]}
