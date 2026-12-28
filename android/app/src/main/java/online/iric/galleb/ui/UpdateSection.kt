package online.iric.galleb.ui

import android.content.ActivityNotFoundException
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import online.iric.galleb.BuildConfig
import online.iric.galleb.R
import online.iric.galleb.updates.AndroidUpdates
import online.iric.galleb.updates.UpdateController
import online.iric.galleb.updates.UpdateException
import online.iric.galleb.updates.UpdatePhase
import online.iric.galleb.updates.UpdateProblem
import online.iric.galleb.updates.canInstallUpdates
import online.iric.galleb.updates.updateInstallIntent
import online.iric.galleb.updates.updatePermissionIntent
import online.iric.galleb.ui.theme.palette

private class UpdateViewModel(updates: AndroidUpdates) : ViewModel() {
    val controller = UpdateController(viewModelScope, updates, BuildConfig.VERSION_CODE)
}

@Composable
private fun rememberUpdates(): UpdateController {
    val context = LocalContext.current
    val model = viewModel { UpdateViewModel(AndroidUpdates(context.applicationContext)) }
    return model.controller
}

@Composable
fun UpdateSection(controller: UpdateController = rememberUpdates()) {
    val context = LocalContext.current
    val state by controller.state.collectAsStateWithLifecycle()
    var confirming by rememberSaveable { mutableStateOf(false) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        // Returning from Settings never installs automatically. The user taps Install update again.
        controller.report(if (canInstallUpdates(context)) null else UpdateProblem.InstallPermission)
    }
    val installer = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        controller.report(UpdateProblem.InstallIncomplete)
    }
    LaunchedEffect(state.installRequested) {
        val file = controller.takeInstallRequest() ?: return@LaunchedEffect
        if (!canInstallUpdates(context)) {
            controller.report(UpdateProblem.InstallPermission)
        } else {
            try {
                installer.launch(updateInstallIntent(context, file))
            } catch (_: ActivityNotFoundException) {
                controller.report(UpdateProblem.InstallerUnavailable)
            } catch (_: SecurityException) {
                controller.report(UpdateProblem.InstallPermission)
            } catch (e: UpdateException) {
                controller.report(e.problem)
            }
        }
    }
    Column(Modifier.padding(top = 24.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Heading(stringResource(R.string.updates_title), 24.sp)
        MutedText(stringResource(R.string.updates_installed, controller.updates.versionName, BuildConfig.VERSION_CODE))
        if (!controller.updates.enabled) {
            MutedText(stringResource(R.string.updates_debug))
        } else {
            when (state.phase) {
                UpdatePhase.Checking -> {
                    MutedText(stringResource(R.string.updates_checking), Modifier.announced())
                    TextButton(onClick = controller::cancel) { Text(stringResource(R.string.cancel)) }
                }
                UpdatePhase.Downloading -> {
                    val size = state.release!!.size
                    LinearProgressIndicator(progress = { state.received.toFloat() / size }, modifier = Modifier.fillMaxWidth())
                    MutedText(stringResource(R.string.updates_downloading, fileSize(state.received), fileSize(size)), Modifier.announced())
                    TextButton(onClick = controller::cancel) { Text(stringResource(R.string.cancel)) }
                }
                UpdatePhase.Available -> {
                    Text(stringResource(R.string.updates_available, state.release!!.versionName), Modifier.announced())
                    ActionButton(stringResource(R.string.updates_update), { confirming = true })
                }
                UpdatePhase.Ready -> {
                    Text(stringResource(R.string.updates_ready), Modifier.announced())
                    if (state.problem == UpdateProblem.InstallPermission) {
                        MutedText(stringResource(R.string.updates_permission_explanation))
                        ActionButton(stringResource(R.string.updates_open_settings), {
                            try {
                                permission.launch(updatePermissionIntent(context))
                            } catch (_: ActivityNotFoundException) {
                                controller.report(UpdateProblem.InstallerUnavailable)
                            } catch (_: SecurityException) {
                                controller.report(UpdateProblem.InstallPermission)
                            }
                        })
                    }
                    ActionButton(stringResource(R.string.updates_install), controller::requestInstall)
                }
                else -> Unit
            }
            if (state.phase == UpdatePhase.Current) MutedText(stringResource(R.string.updates_current), Modifier.announced())
            if (state.phase == UpdatePhase.Unpublished) MutedText(stringResource(R.string.updates_unpublished), Modifier.announced())
            state.problem?.let {
                MessageBox(stringResource(it.message()), palette.error, Modifier.announced())
            }
            if (state.phase != UpdatePhase.Checking && state.phase != UpdatePhase.Downloading) {
                LinkButton(stringResource(R.string.updates_check), { confirming = true; controller.check() })
            }
        }
    }
    if (confirming && state.phase == UpdatePhase.Available) {
        AlertDialog(
            onDismissRequest = { confirming = false },
            title = { Text(stringResource(R.string.updates_confirm_title, state.release!!.versionName)) },
            text = { Text(stringResource(R.string.updates_confirm, fileSize(state.release!!.size))) },
            confirmButton = {
                Button(onClick = { confirming = false; controller.download() }) { Text(stringResource(R.string.updates_update)) }
            },
            dismissButton = { TextButton(onClick = { confirming = false }) { Text(stringResource(R.string.cancel)) } },
        )
    }
}

private fun UpdateProblem.message(): Int = when (this) {
    UpdateProblem.Network -> R.string.updates_network
    UpdateProblem.InvalidRelease -> R.string.updates_invalid_release
    UpdateProblem.InvalidApk -> R.string.updates_invalid_apk
    UpdateProblem.Storage -> R.string.updates_storage
    UpdateProblem.InstallPermission -> R.string.updates_permission
    UpdateProblem.InstallerUnavailable -> R.string.updates_no_installer
    UpdateProblem.InstallIncomplete -> R.string.updates_incomplete
}
