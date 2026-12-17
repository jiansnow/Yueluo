"""Use a single Windows Shell recycle operation. No fallback to permanent removal."""
from pathlib import Path

# IFileOperation flags. Require recycling and stop the operation on any error.
RECYCLE_ON_DELETE = 0x00080000
EARLY_FAILURE = 0x00100000
NO_ERROR_UI = 0x0400
WANT_NUKE_WARNING = 0x4000
SILENT = 0x0004
ALLOW_UNDO = 0x0040


def _move(shell, com, path: Path) -> None:
    operation = com.CoCreateInstance(shell.CLSID_FileOperation, None,
                                     com.CLSCTX_INPROC_SERVER, shell.IID_IFileOperation)
    operation.SetOperationFlags(RECYCLE_ON_DELETE | EARLY_FAILURE | NO_ERROR_UI |
                                WANT_NUKE_WARNING | SILENT | ALLOW_UNDO)
    item = shell.SHCreateItemFromParsingName(str(path), None, shell.IID_IShellItem)
    operation.DeleteItem(item, None)
    operation.PerformOperations()
    if operation.GetAnyOperationsAborted() or path.exists():
        raise OSError("回收站操作未完成")


def recycle(path: Path) -> None:
    import pythoncom
    import win32file
    from win32com.shell import shell

    if not path.is_absolute() or path.parent == path or path.is_symlink() or path.is_junction():
        raise OSError("无法回收该目录")
    if win32file.GetDriveType(path.anchor) != 3:  # DRIVE_FIXED
        raise OSError("仅支持本地固定磁盘")
    pythoncom.CoInitializeEx(pythoncom.COINIT_APARTMENTTHREADED)
    try:
        _move(shell, pythoncom, path)
    finally:
        pythoncom.CoUninitialize()
