use super::{Kind, StartupItem};
use windows::{
    Win32::{
        Foundation::{VARIANT_FALSE, VARIANT_TRUE},
        System::{
            Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
            TaskScheduler::{
                IExecAction, IRegisteredTask, ITaskFolder, ITaskService, TASK_ACTION_EXEC,
                TASK_ENUM_HIDDEN, TASK_TRIGGER_BOOT, TASK_TRIGGER_LOGON, TaskScheduler,
            },
            Variant::VARIANT,
        },
    },
    core::{BSTR, Interface, Result},
};

fn root() -> Result<ITaskFolder> {
    // SAFETY: Calls stay on the worker's COM apartment and connect to the local scheduler.
    unsafe {
        let scheduler: ITaskService = CoCreateInstance(&TaskScheduler, None, CLSCTX_INPROC_SERVER)?;
        let empty = VARIANT::default();
        scheduler.Connect(&empty, &empty, &empty, &empty)?;
        scheduler.GetFolder(&BSTR::from("\\"))
    }
}

pub(super) fn collect(items: &mut Vec<StartupItem>) -> Result<()> {
    let mut stack = vec![root()?];
    while let Some(folder) = stack.pop() {
        // SAFETY: These COM collections are one-based and each inaccessible item is skipped.
        unsafe {
            if let Ok(children) = folder.GetFolders(0) {
                for i in 1..=children.Count().unwrap_or_default() {
                    if let Ok(child) = children.get_Item(&VARIANT::from(i)) {
                        stack.push(child);
                    }
                }
            }
            if let Ok(tasks) = folder.GetTasks(TASK_ENUM_HIDDEN.0) {
                for i in 1..=tasks.Count().unwrap_or_default() {
                    if let Ok(task) = tasks.get_Item(&VARIANT::from(i))
                        && let Ok(Some(item)) = describe(&task)
                    {
                        items.push(item);
                    }
                }
            }
        }
    }
    Ok(())
}

fn describe(task: &IRegisteredTask) -> Result<Option<StartupItem>> {
    // SAFETY: The local COM interfaces stay in this apartment. All output pointers refer to live variables.
    unsafe {
        let definition = task.Definition()?;
        let triggers = definition.Triggers()?;
        let mut count = 0;
        triggers.Count(&mut count)?;
        let mut source = None;
        for i in 1..=count {
            let mut kind = Default::default();
            triggers.get_Item(i)?.Type(&mut kind)?;
            match kind {
                TASK_TRIGGER_BOOT => source = Some("At boot"),
                TASK_TRIGGER_LOGON => source = Some("At sign-in"),
                _ => {}
            }
        }
        let Some(source) = source else {
            return Ok(None);
        };
        let actions = definition.Actions()?;
        actions.Count(&mut count)?;
        let mut command = String::new();
        for i in 1..=count {
            let action = actions.get_Item(i)?;
            let mut kind = Default::default();
            action.Type(&mut kind)?;
            if kind == TASK_ACTION_EXEC {
                let exec = action.cast::<IExecAction>()?;
                let mut path = BSTR::new();
                let mut args = BSTR::new();
                exec.Path(&mut path)?;
                exec.Arguments(&mut args)?;
                command = format!("\"{}\" {args}", path.to_string().trim_matches('"'))
                    .trim_end()
                    .to_owned();
                break;
            }
        }
        Ok(Some(StartupItem::new(
            Kind::Task,
            task.Name()?.to_string(),
            command,
            task.Path()?.to_string(),
            source.into(),
            task.Enabled()?.as_bool(),
        )))
    }
}

pub(super) fn set(item: &StartupItem, enabled: bool) -> super::Result<bool> {
    // SAFETY: Use the existing scheduler object only after rechecking the native entry's identity.
    unsafe {
        let task = root()
            .and_then(|folder| folder.GetTask(&BSTR::from(item.location.as_str())))
            .map_err(|e| e.to_string())?;
        if describe(&task)
            .map_err(|e| e.to_string())?
            .is_none_or(|entry| entry.id != item.id)
        {
            return Err("The task changed. Refresh and try again.".into());
        }
        task.SetEnabled(if enabled { VARIANT_TRUE } else { VARIANT_FALSE })
            .map_err(|e| e.to_string())?;
        task.Enabled()
            .map(|value| value.as_bool())
            .map_err(|e| e.to_string())
    }
}
