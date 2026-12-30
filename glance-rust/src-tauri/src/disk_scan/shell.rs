use std::ptr::null_mut;
use windows::{
    Win32::{
        Foundation::{E_ABORT, ERROR_CANCELLED, HWND},
        System::Com::{
            CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
            CoTaskMemFree, CoUninitialize,
        },
        UI::Shell::{
            FOF_NO_CONNECTED_ELEMENTS, FOF_NORECURSEREPARSE, FOF_WANTNUKEWARNING,
            FOFX_RECYCLEONDELETE, FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS, FileOpenDialog,
            FileOperation, IFileOpenDialog, IFileOperation, IFileOperationProgressSink,
            IFileOperationProgressSink_Impl, IShellItem, SHCreateItemFromParsingName,
            SHOpenFolderAndSelectItems, SHParseDisplayName, SIGDN_FILESYSPATH,
            TSF_DELETE_RECYCLE_IF_POSSIBLE,
        },
    },
    core::{HRESULT, HSTRING, PCWSTR, Ref, Result, implement, w},
};

fn apartment<T>(work: impl FnOnce() -> Result<T>) -> super::Result<T> {
    // SAFETY: All shell objects are confined to this worker and released before uninitialization.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED)
            .ok()
            .map_err(|e| e.to_string())?;
        let result = work();
        CoUninitialize();
        result.map_err(|e| e.to_string())
    }
}

fn owner(window: &tauri::Window) -> super::Result<HWND> {
    window.hwnd().map(|h| HWND(h.0)).map_err(|e| e.to_string())
}

pub(crate) fn pick(window: tauri::Window) -> super::Result<Option<String>> {
    pick_path(window, true)
}

pub(crate) fn pick_path(window: tauri::Window, folder: bool) -> super::Result<Option<String>> {
    Ok(pick_paths(window, folder, false)?.pop())
}

pub(crate) fn pick_paths(
    window: tauri::Window,
    folder: bool,
    multiple: bool,
) -> super::Result<Vec<String>> {
    let owner = owner(&window)?;
    // SAFETY: The dialog owns its output item. Free the separately allocated path after copying it.
    apartment(|| unsafe {
        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
        let mut options = dialog.GetOptions()? | FOS_FORCEFILESYSTEM;
        if multiple {
            options |= windows::Win32::UI::Shell::FOS_ALLOWMULTISELECT;
        }
        dialog.SetOptions(if folder {
            options | FOS_PICKFOLDERS
        } else {
            options
        })?;
        dialog.SetTitle(if folder {
            w!("Choose a folder")
        } else {
            w!("Choose a file")
        })?;
        if let Err(e) = dialog.Show(Some(owner)) {
            return if e.code() == ERROR_CANCELLED.to_hresult() {
                Ok(Vec::new())
            } else {
                Err(e)
            };
        }
        let items = dialog.GetResults()?;
        (0..items.GetCount()?)
            .map(|i| {
                let path = items.GetItemAt(i)?.GetDisplayName(SIGDN_FILESYSPATH)?;
                let result = path.to_string();
                CoTaskMemFree(Some(path.0.cast()));
                Ok(result?)
            })
            .collect()
    })
}

pub(crate) fn reveal(path: &str) -> super::Result<()> {
    // SAFETY: The item ID is owned by this scope and used only to select the item in Explorer.
    apartment(|| unsafe {
        let mut id = null_mut();
        SHParseDisplayName(&HSTRING::from(path), None, &mut id, 0, None)?;
        let result = SHOpenFolderAndSelectItems(id, None, 0);
        CoTaskMemFree(Some(id.cast()));
        result
    })
}

pub(crate) fn recycle(window: tauri::Window, path: &str) -> super::Result<()> {
    let owner = owner(&window)?;
    // SAFETY: The shell receives only the validated item and a sink that vetoes permanent removal.
    apartment(|| unsafe {
        let item: IShellItem = SHCreateItemFromParsingName(&HSTRING::from(path), None)?;
        let operation: IFileOperation =
            CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER)?;
        operation.SetOwnerWindow(owner)?;
        operation.SetOperationFlags(
            FOFX_RECYCLEONDELETE
                | FOF_NO_CONNECTED_ELEMENTS
                | FOF_NORECURSEREPARSE
                | FOF_WANTNUKEWARNING,
        )?;
        let sink: IFileOperationProgressSink = RecycleOnly.into();
        operation.DeleteItem(&item, &sink)?;
        operation.PerformOperations()?;
        if operation.GetAnyOperationsAborted()?.as_bool() {
            return Err(E_ABORT.into());
        }
        Ok(())
    })?;
    match std::fs::symlink_metadata(path) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        _ => Err("Could not verify the move to the Recycle Bin. Scan again.".into()),
    }
}

#[implement(IFileOperationProgressSink)]
struct RecycleOnly;

fn require_recycle(flags: u32) -> Result<()> {
    if flags & TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32 == 0 {
        return Err(E_ABORT.into());
    }
    Ok(())
}

impl IFileOperationProgressSink_Impl for RecycleOnly_Impl {
    fn PreDeleteItem(&self, flags: u32, _: Ref<IShellItem>) -> Result<()> {
        require_recycle(flags)
    }
    fn PostDeleteItem(
        &self,
        _: u32,
        _: Ref<IShellItem>,
        status: HRESULT,
        _: Ref<IShellItem>,
    ) -> Result<()> {
        status.ok()
    }
    fn StartOperations(&self) -> Result<()> {
        Ok(())
    }
    fn FinishOperations(&self, status: HRESULT) -> Result<()> {
        status.ok()
    }
    fn PreRenameItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR) -> Result<()> {
        Err(E_ABORT.into())
    }
    fn PostRenameItem(
        &self,
        _: u32,
        _: Ref<IShellItem>,
        _: &PCWSTR,
        _: HRESULT,
        _: Ref<IShellItem>,
    ) -> Result<()> {
        Ok(())
    }
    fn PreMoveItem(
        &self,
        _: u32,
        _: Ref<IShellItem>,
        _: Ref<IShellItem>,
        _: &PCWSTR,
    ) -> Result<()> {
        Err(E_ABORT.into())
    }
    fn PostMoveItem(
        &self,
        _: u32,
        _: Ref<IShellItem>,
        _: Ref<IShellItem>,
        _: &PCWSTR,
        _: HRESULT,
        _: Ref<IShellItem>,
    ) -> Result<()> {
        Ok(())
    }
    fn PreCopyItem(
        &self,
        _: u32,
        _: Ref<IShellItem>,
        _: Ref<IShellItem>,
        _: &PCWSTR,
    ) -> Result<()> {
        Err(E_ABORT.into())
    }
    fn PostCopyItem(
        &self,
        _: u32,
        _: Ref<IShellItem>,
        _: Ref<IShellItem>,
        _: &PCWSTR,
        _: HRESULT,
        _: Ref<IShellItem>,
    ) -> Result<()> {
        Ok(())
    }
    fn PreNewItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR) -> Result<()> {
        Err(E_ABORT.into())
    }
    fn PostNewItem(
        &self,
        _: u32,
        _: Ref<IShellItem>,
        _: &PCWSTR,
        _: &PCWSTR,
        _: u32,
        _: HRESULT,
        _: Ref<IShellItem>,
    ) -> Result<()> {
        Ok(())
    }
    fn UpdateProgress(&self, _: u32, _: u32) -> Result<()> {
        Ok(())
    }
    fn ResetTimer(&self) -> Result<()> {
        Ok(())
    }
    fn PauseTimer(&self) -> Result<()> {
        Ok(())
    }
    fn ResumeTimer(&self) -> Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_permanent_removal_even_when_other_transfer_flags_are_set() {
        let recycle = TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32;
        assert!(require_recycle(!recycle).is_err());
        assert!(require_recycle(recycle).is_ok());
    }
}
