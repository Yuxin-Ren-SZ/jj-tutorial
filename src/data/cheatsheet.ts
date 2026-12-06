// Git → jj command mapping for the cheat sheet. Notes are per-locale.
import type { Locale } from '../i18n/ui';

export interface CheatRow {
  git: string;
  jj: string;
  note: Record<Locale, string>;
}
export interface CheatSection {
  title: Record<Locale, string>;
  rows: CheatRow[];
}

const n = (en: string, zh: string) => ({ en, 'zh-cn': zh });

export const CHEATSHEET: CheatSection[] = [
  {
    title: n('Setup', '设置'),
    rows: [
      { git: 'git init', jj: 'jj git init', note: n('Creates a colocated repo (.git + .jj).', '创建共置仓库（.git + .jj）。') },
      { git: 'git clone <url>', jj: 'jj git clone <url>', note: n('', '') },
      { git: '(existing repo)', jj: 'jj git init', note: n('Run inside an existing Git repo to start using jj there.', '在现有 Git 仓库中运行，即可开始使用 jj。') },
      { git: 'git config user.name …', jj: 'jj config set --user user.name …', note: n('', '') },
    ],
  },
  {
    title: n('Inspect', '查看'),
    rows: [
      { git: 'git status', jj: 'jj st', note: n('', '') },
      { git: 'git log --graph', jj: 'jj log', note: n('Shows mutable commits + context by default; use -r for more.', '默认显示可变提交及上下文；用 -r 查看更多。') },
      { git: 'git log --all', jj: "jj log -r 'all()'", note: n('', '') },
      { git: 'git diff HEAD', jj: 'jj diff', note: n('Changes in @ vs its parent.', '@ 相对于父提交的改动。') },
      { git: 'git show <rev>', jj: 'jj show <rev>', note: n('', '') },
      { git: 'git diff A B', jj: 'jj diff --from A --to B', note: n('', '') },
      { git: 'git blame <file>', jj: 'jj file annotate <file>', note: n('', '') },
    ],
  },
  {
    title: n('Making changes', '创建改动'),
    rows: [
      { git: 'git add <file>', jj: '(nothing)', note: n('Files are tracked automatically; the working copy is a commit.', '文件会被自动跟踪；工作副本就是一个提交。') },
      { git: 'git commit -a -m "msg"', jj: 'jj commit -m "msg"', note: n('= jj describe -m "msg" + jj new', '= jj describe -m "msg" + jj new') },
      { git: 'git commit <files>', jj: 'jj commit <files>', note: n('Only the given files go into the commit.', '只有指定的文件进入提交。') },
      { git: 'git commit --amend', jj: '(just edit files) / jj squash', note: n('Edits amend @ automatically; jj squash moves @ into its parent.', '修改会自动修订 @；jj squash 把 @ 移入父提交。') },
      { git: 'git commit --amend -m "msg"', jj: 'jj describe -m "msg"', note: n('Works on any mutable commit: jj describe <rev> -m …', '对任何可变提交都适用：jj describe <rev> -m …') },
      { git: 'git stash', jj: 'jj new <rev>', note: n('Your old change stays where it is. Come back with jj edit.', '旧的 change 留在原处，用 jj edit 回来。') },
      { git: 'git checkout <rev>', jj: 'jj new <rev>', note: n('Starts a new change on top. Use jj edit <rev> to edit it directly.', '在其之上开始新 change。用 jj edit <rev> 直接编辑它。') },
      { git: 'git restore <file>', jj: 'jj restore <file>', note: n('', '') },
      { git: 'git reset --hard', jj: 'jj restore / jj abandon', note: n('Discard changes in @, or throw the whole change away.', '丢弃 @ 中的改动，或者整个丢弃这个 change。') },
    ],
  },
  {
    title: n('Rewriting history', '重写历史'),
    rows: [
      { git: 'git rebase -i (edit)', jj: 'jj edit <rev>', note: n('Descendants are rebased automatically.', '后代提交会被自动变基。') },
      { git: 'git rebase -i (fixup)', jj: 'jj squash --into <rev>', note: n('Or jj absorb to route fixes automatically.', '或用 jj absorb 自动分发修改。') },
      { git: 'git rebase -i (reword)', jj: 'jj describe <rev> -m …', note: n('', '') },
      { git: 'git rebase -i (drop)', jj: 'jj abandon <rev>', note: n('', '') },
      { git: 'git rebase -i (reorder)', jj: 'jj rebase -r <rev> -B <other>', note: n('', '') },
      { git: 'git add -p && git commit', jj: 'jj split', note: n('Interactive in a real terminal; jj split <files> by file.', '在真实终端中是交互式的；jj split <文件> 按文件拆分。') },
      { git: 'git cherry-pick <rev>', jj: 'jj duplicate <rev> -o @', note: n('', '') },
      { git: 'git revert <rev>', jj: 'jj revert -r <rev> -B @', note: n('', '') },
    ],
  },
  {
    title: n('Branches and merging', '分支与合并'),
    rows: [
      { git: 'git switch -c <name>', jj: 'jj new <base>', note: n('Branches are anonymous until you need a name.', '在需要名字之前，分支都是匿名的。') },
      { git: 'git branch <name>', jj: 'jj bookmark create <name>', note: n('', '') },
      { git: 'git branch -f <name> <rev>', jj: 'jj bookmark set <name> -r <rev>', note: n('', '') },
      { git: 'git branch -d <name>', jj: 'jj bookmark delete <name>', note: n('', '') },
      { git: 'git branch', jj: 'jj bookmark list', note: n('', '') },
      { git: 'git merge A B', jj: 'jj new A B', note: n('A merge is a commit with several parents.', '合并就是有多个父提交的提交。') },
      { git: 'git rebase main', jj: 'jj rebase -b @ -o main', note: n('', '') },
      { git: 'git rebase --onto X A B', jj: 'jj rebase -s <A+> -o X', note: n('', '') },
    ],
  },
  {
    title: n('Remotes', '远程'),
    rows: [
      { git: 'git fetch', jj: 'jj git fetch', note: n('', '') },
      { git: 'git pull', jj: 'jj git fetch && jj rebase -b @ -o main', note: n('jj never rebases your work behind your back.', 'jj 从不在背后对你的工作变基。') },
      { git: 'git push', jj: 'jj git push', note: n('Pushes tracked bookmarks that changed; always force-with-lease.', '推送有变化的已跟踪书签；总是 force-with-lease。') },
      { git: 'git push -u origin <name>', jj: 'jj git push -b <name>', note: n('', '') },
      { git: 'git push origin HEAD:<auto>', jj: 'jj git push -c @-', note: n('Creates a push-<change-id> bookmark.', '创建 push-<change-id> 书签。') },
      { git: 'git push --delete origin <name>', jj: 'jj bookmark delete <name> && jj git push --deleted', note: n('', '') },
      { git: 'git branch -u origin/<name>', jj: 'jj bookmark track <name>@origin', note: n('', '') },
    ],
  },
  {
    title: n('Conflicts', '冲突'),
    rows: [
      { git: 'git mergetool', jj: 'jj resolve', note: n('', '') },
      { git: 'git rebase --continue', jj: '(not needed)', note: n('Operations never stop halfway; conflicts are stored in commits.', '操作永远不会中途停下；冲突保存在提交中。') },
      { git: 'git rebase --abort', jj: 'jj undo', note: n('', '') },
      { git: 'git diff --name-only --diff-filter=U', jj: 'jj resolve --list', note: n('', '') },
    ],
  },
  {
    title: n('Undo and history', '撤销与历史'),
    rows: [
      { git: 'git reflog', jj: 'jj op log', note: n('Covers the whole repo, not one ref.', '覆盖整个仓库，而不是单个引用。') },
      { git: 'git reset --hard HEAD@{n}', jj: 'jj undo / jj op restore <id>', note: n('', '') },
      { git: '(no equivalent)', jj: 'jj evolog', note: n('Every version of one change.', '一个 change 的每一个版本。') },
      { git: 'git worktree add', jj: 'jj workspace add <path>', note: n('', '') },
    ],
  },
];
