from sqlite3 import Row

from .config import require
from .course_order import course_key
from .database import Actor, DB, audit, now
from .library_models import (
    MAX_FILE, MAX_ID, Account, Amendment, Category, Decision, ExistingCategory,
    Filters, Publication, Revision, Submission, Withdrawal,
)

PAGE_SIZE = 12
MAX_LIBRARY = 2 * 1024**3
MAX_PENDING = 10
COMMANDS = {
    'publish': (Publication, ('pending', 'hidden')),
    'edit': (Publication, ('pending', 'published', 'rejected', 'hidden')),
    'suggest': (Publication, ('published',)),
    'withdraw': (Withdrawal, ('published',)),
    'accept': (Publication, ('published',)),
    'decline': (Decision, ('published',)),
    'reject': (Decision, ('pending',)),
    'hide': (Decision, ('published',)),
    'delete': (Revision, ('pending', 'rejected', 'hidden')),
}


def check_account(actor: Actor, data: Account) -> None:
    require(data.uid == actor.uid, '账号已切换，请刷新后重试。', 403)


def check_category(db: DB, key: int, expected: str | None = None) -> None:
    require(0 < key <= MAX_ID, '课程分类不存在，请刷新后重试。', 404)
    row = db.execute('SELECT name FROM library_categories WHERE id=?', (key,)).fetchone()
    require(row, '课程分类不存在，请刷新后重试。', 404)
    # 分类更名不改变资料版本，审核与管理操作还须核对管理员所见的名称。
    require(expected is None or expected == row['name'], '课程分类已更名，请刷新并重新确认。', 409)


def category_change(db: DB, actor: Actor, key: int | None, data: Account) -> dict:
    actor.authorize()
    check_account(actor, data)
    if key is not None:
        require(isinstance(data, ExistingCategory), '请提供原分类名称。', 422)
        check_category(db, key, data.expectedName)
    if isinstance(data, Category):
        duplicate = db.execute('SELECT 1 FROM library_categories WHERE name=? AND id<>?',
                               (data.name, key or 0)).fetchone()
        require(not duplicate, '该课程分类已存在。', 409)
        if key is None:
            key = db.execute('INSERT INTO library_categories(name) VALUES(?)', (data.name,)).lastrowid
            action = 'create'
        else:
            db.execute('UPDATE library_categories SET name=? WHERE id=?', (data.name, key))
            action = 'rename'
    else:
        in_use = db.execute('''SELECT 1 FROM library_materials WHERE category_id=?
                               UNION ALL SELECT 1 FROM library_proposals WHERE category_id=? LIMIT 1''',
                            (key, key)).fetchone()
        require(not in_use, '分类中仍有资料，请先移至其他分类或删除资料。', 409)
        db.execute('DELETE FROM library_categories WHERE id=?', (key,))
        action = 'delete'
    audit(db, actor.uid, 'library_category_' + action, key)
    return {'id': key}


def predicate(actor: Actor, filters: Filters) -> tuple[str, list]:
    conditions, values = [], []
    status = filters.status
    private = filters.scope != 'published'
    if filters.scope == 'review':
        actor.authorize()
        status = status or 'pending'
    elif filters.scope == 'mine':
        conditions.append('m.uid=?')
        values.append(actor.uid)
    else:
        status = 'published'
    if status in ('pending', 'rejected'):
        conditions.append('(m.status=? OR r.status=?)')
        values.extend((status, status))
    elif status and status != 'all':
        conditions.append('m.status=?')
        values.append(status)
    if filters.category:
        conditions.append('(? IN (m.category_id,r.category_id))' if private else 'm.category_id=?')
        values.append(filters.category)
    if query := filters.q.strip():
        # 广场只能按已发布信息命中，即使投稿人自己在广场搜索，也与其他读者看到的一致。
        match = "instr(lower(m.title || ' ' || m.description || ' ' || c.name),lower(?))>0"
        values.append(query)
        if private:
            match += " OR instr(lower(r.title || ' ' || r.description || ' ' || rc.name),lower(?))>0"
            values.append(query)
        conditions.append('(' + match + ')')
    return ' AND '.join(conditions) or '1', values


def visible_item(actor: Actor, row: Row) -> dict:
    item = dict(row)
    item['mine'] = item.pop('uid') == actor.uid
    proposal = {key.removeprefix('draft_'): item.pop(key) for key in row.keys() if key.startswith('draft_')}
    if not (item['mine'] or actor.staff()):
        del item['author'], item['reason']
    elif proposal['id'] is not None:
        item['proposal'] = proposal
    return item


def pending_count(db: DB, uid: int | None) -> int:
    if uid is None:
        return db.execute("""SELECT (SELECT COUNT(*) FROM library_materials WHERE status='pending')
                                  + (SELECT COUNT(*) FROM library_proposals WHERE status='pending')""").fetchone()[0]
    return db.execute("""SELECT COUNT(*) FROM library_materials m
                         LEFT JOIN library_proposals r ON r.material=m.id
                         WHERE m.uid=? AND (m.status='pending' OR r.status='pending')""", (uid,)).fetchone()[0]


def list_materials(db: DB, actor: Actor, filters: Filters) -> dict:
    condition, params = predicate(actor, filters)
    source = ''' FROM library_materials m JOIN library_categories c ON c.id=m.category_id
                 JOIN people p ON p.uid=m.uid
                 LEFT JOIN library_proposals r ON r.material=m.id AND (m.uid=? OR ?)
                 LEFT JOIN library_categories rc ON rc.id=r.category_id'''
    params = [actor.uid, actor.staff(), *params]
    total = db.execute('SELECT COUNT(*)' + source + ' WHERE ' + condition, params).fetchone()[0]
    fields = '''SELECT m.id,m.uid,m.title,m.description,m.category_id AS categoryId,c.name AS category,
                m.status,m.pages,m.size,m.created,m.updated,m.version,p.name AS author,m.reason,
                r.id AS draft_id,r.title AS draft_title,r.description AS draft_description,
                r.category_id AS draft_categoryId,rc.name AS draft_category,r.status AS draft_status,
                r.reason AS draft_reason,r.updated AS draft_updated'''
    newest = 'm.updated' if filters.scope == 'published' else 'MAX(m.updated,COALESCE(r.updated,0))'
    ordering = ' ORDER BY ' + newest + ' DESC,m.id DESC LIMIT ? OFFSET ?'
    rows = db.execute(fields + source + ' WHERE ' + condition + ordering,
                      [*params, PAGE_SIZE, (filters.page - 1) * PAGE_SIZE])
    categories = [dict(row) for row in db.execute('''
        SELECT c.id,c.name,COUNT(m.id) AS count FROM library_categories c
        LEFT JOIN library_materials m ON m.category_id=c.id AND m.status='published'
        GROUP BY c.id ORDER BY c.id''')]
    categories.sort(key=lambda c: course_key(c['name']))
    return {
        'uid': actor.uid, 'total': total, 'page': filters.page, 'pageSize': PAGE_SIZE,
        'items': [visible_item(actor, row) for row in rows], 'categories': categories,
        'pendingCount': pending_count(db, None if actor.staff() else actor.uid),
        'publishedCount': sum(c['count'] for c in categories),
    }


def material(db: DB, key: int) -> Row:
    require(0 < key <= MAX_ID, '资料不存在。', 404)
    row = db.execute('''SELECT uid,status,version,pages,size,title,description,category_id
                        FROM library_materials WHERE id=?''', (key,)).fetchone()
    require(row, '资料不存在。', 404)
    return row


def check_version(row: Row, version: int) -> None:
    require(row['version'] == version, '资料已变更，请刷新后重新查看。', 409)


def download(db: DB, actor: Actor, key: int, version: int) -> bytes:
    row = material(db, key)
    require(row['status'] == 'published' or row['uid'] == actor.uid or actor.staff(), '资料不存在。', 404)
    check_version(row, version)
    file = db.execute('SELECT content FROM library_files WHERE material=?', (key,)).fetchone()
    require(file, '资料文件暂不可用。', 503)
    return file['content']


def check_submission(db: DB, actor: Actor, key: int | None, data: Submission) -> Row | None:
    check_account(actor, data)
    previous = None
    if key is not None:
        previous = material(db, key)
        require(previous['uid'] == actor.uid, '仅投稿人可以重新提交。', 403)
        require(isinstance(data, Amendment), '请提供资料版本。', 422)
        check_version(previous, data.version)
        require(previous['status'] != 'published', '已发布资料请使用信息修改功能。更换文件前需联系管理员下架。', 409)
    check_category(db, data.categoryId)
    if previous is None or previous['status'] != 'pending':
        require(pending_count(db, actor.uid) < MAX_PENDING, '最多同时提交 10 份待审核资料。', 409)
    return previous


def check_quota(db: DB, file: bytes, pages: int, previous: Row | None) -> None:
    require(0 < len(file) <= MAX_FILE, '处理后的资料不能超过 20 MiB。', 413)
    require(1 <= pages <= 500, '每份资料应为 1 至 500 页。', 413)
    used = db.execute('SELECT COALESCE(SUM(size),0) FROM library_materials').fetchone()[0]
    remaining = MAX_LIBRARY - used + (previous['size'] if previous else 0)
    require(len(file) <= remaining, '资料库空间不足，请联系管理员。', 507)


def submit(db: DB, actor: Actor, key: int | None, data: Submission, cleaned: tuple[bytes, int] | None) -> dict:
    previous = check_submission(db, actor, key, data)
    if cleaned is not None:
        content, pages = cleaned
        check_quota(db, content, pages, previous)
        size = len(content)
    else:
        require(previous, '请选择 PDF 资料。', 422)
        pages, size = previous['pages'], previous['size']
    ts = now()
    fields = (data.title, data.description, data.categoryId, pages, size, ts)
    if key is None:
        key = db.execute('''INSERT INTO library_materials
                (title,description,category_id,pages,size,updated,uid,created,status)
                VALUES (?,?,?,?,?,?,?,?,'pending')''', (*fields, actor.uid, ts)).lastrowid
        action = 'submit'
    else:
        db.execute('''UPDATE library_materials SET title=?,description=?,category_id=?,pages=?,size=?,
                      updated=?,status='pending',reason='',version=version+1 WHERE id=?''', (*fields, key))
        action = 'resubmit'
    if cleaned is not None:
        db.execute('''INSERT INTO library_files(material,content) VALUES(?,?)
                      ON CONFLICT(material) DO UPDATE SET content=excluded.content''', (key, content))
    audit(db, actor.uid, 'library_' + action, key)
    return {'id': key}


def current_proposal(db: DB, key: int, expected: int, op: str) -> Row | None:
    row = db.execute('SELECT * FROM library_proposals WHERE material=?', (key,)).fetchone()
    require(expected == (row['id'] if row else 0), '投稿人的修改已变化，请刷新后重新查看。', 409)
    if op in ('accept', 'decline'):
        require(row and row['status'] == 'pending', '没有待审核的信息修改。', 409)
    return row


def replace_proposal(db: DB, key: int, title: str, description: str, category: int, reason: str = '') -> None:
    # 修改和退回均产生新的编号，已打开的旧页面无法误批后来提交的版本。
    db.execute('DELETE FROM library_proposals WHERE material=?', (key,))
    db.execute('''INSERT INTO library_proposals(material,title,description,category_id,status,reason,updated)
                  VALUES(?,?,?,?,?,?,?)''',
               (key, title, description, category, 'rejected' if reason else 'pending', reason, now()))


def metadata(db: DB, key: int, op: str, data: Publication) -> None:
    fields = (data.title, data.description, data.categoryId, now(), key)
    if op == 'edit':
        db.execute('''UPDATE library_materials SET title=?,description=?,category_id=?,updated=?,
                      version=version+1 WHERE id=?''', fields)
    else:
        db.execute('''UPDATE library_materials SET title=?,description=?,category_id=?,updated=?,
                      status='published',reason='',version=version+1 WHERE id=?''', fields)
        if op == 'accept':
            db.execute('DELETE FROM library_proposals WHERE material=?', (key,))


def validate_change(row: Row, previous: Row | None, data: Publication) -> None:
    proposed = data.title, data.description, data.categoryId
    current = row['title'], row['description'], row['category_id']
    require(proposed != current, '修改与当前公开信息相同，请先修改内容或撤回已有申请。', 409)
    if previous:
        old = previous['title'], previous['description'], previous['category_id']
        require(proposed != old, '尚未改动上次提交的内容。', 409)


def moderate(db: DB, actor: Actor, key: int, op: str, data: Revision) -> dict:
    check_account(actor, data)
    row = material(db, key)
    if op in ('suggest', 'withdraw'):
        require(row['uid'] == actor.uid, '仅投稿人可以提交或撤回信息修改。', 403)
    elif op != 'delete' or row['uid'] != actor.uid:
        actor.authorize()
    check_version(row, data.version)
    model, allowed = COMMANDS[op]
    require(isinstance(data, model), '缺少审核信息。', 422)
    require(row['status'] in allowed, '资料状态已变化或不支持该操作，已发布资料请先下架。', 409)
    if isinstance(data, Withdrawal):
        current_proposal(db, key, data.proposalId, op)
        db.execute('DELETE FROM library_proposals WHERE material=?', (key,))
    elif isinstance(data, Publication):
        previous = current_proposal(db, key, data.proposalId, op)
        check_category(db, data.categoryId, data.categoryName)
        if op == 'suggest':
            validate_change(row, previous, data)
            if not previous or previous['status'] != 'pending':
                require(pending_count(db, actor.uid) < MAX_PENDING, '最多同时提交 10 份待审核资料。', 409)
            replace_proposal(db, key, data.title, data.description, data.categoryId)
        else:
            metadata(db, key, op, data)
    elif isinstance(data, Decision):
        previous = current_proposal(db, key, data.proposalId, op)
        if op == 'decline':
            replace_proposal(db, key, previous['title'], previous['description'], previous['category_id'], data.reason)
        else:
            status = 'rejected' if op == 'reject' else 'hidden'
            db.execute('''UPDATE library_materials SET status=?,reason=?,version=version+1,updated=? WHERE id=?''',
                       (status, data.reason, now(), key))
            if op == 'hide':
                db.execute('DELETE FROM library_proposals WHERE material=?', (key,))
    else:
        db.execute('DELETE FROM library_materials WHERE id=?', (key,))
    audit(db, actor.uid, 'library_' + op, key)
    return {'id': key}
