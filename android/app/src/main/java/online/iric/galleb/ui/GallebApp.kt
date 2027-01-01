package online.iric.galleb.ui

import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.viewmodel.compose.LocalViewModelStoreOwner
import androidx.lifecycle.viewmodel.compose.rememberViewModelStoreOwner
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.rememberNavController
import androidx.navigation.NavDestination
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.toRoute
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import online.iric.galleb.auth.Account
import online.iric.galleb.auth.AuthStatus
import online.iric.galleb.auth.demoAccount
import online.iric.galleb.auth.Provider
import online.iric.galleb.auth.SessionState
import online.iric.galleb.gallery.AlbumDownloads
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.GalleryLink
import online.iric.galleb.gallery.GallerySource
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.withVisibleAccess
import online.iric.galleb.R
import online.iric.galleb.recognition.FaceScans
import online.iric.galleb.Services
import online.iric.galleb.ui.theme.AppearanceSettings
import online.iric.galleb.ui.theme.GallebTheme
import online.iric.galleb.ui.theme.LocalAppearance
import online.iric.galleb.ui.theme.pageBackground
import online.iric.galleb.ui.theme.palette

@Serializable
internal data object AlbumsRoute

/** @property showsPeople whether to begin with the people who have access. */
@Serializable
internal data class AlbumRoute(
    val id: String,
    val photo: String? = null,
    val person: String? = null,
    val showsPeople: Boolean = false,
)

@Serializable
internal data object FavoritesRoute

/** @property album the one to search, or null for all of them. */
@Serializable
internal data class SearchRoute(val album: String? = null)

/** @property album the one to show, or null for all of them. */
@Serializable
internal data class MapRoute(val album: String? = null)

/**
 * @property album the one to show, or null for all of them.
 * @property date the day whose photos to open.
 */
@Serializable
internal data class CalendarRoute(val album: String? = null, val date: String? = null)

@Serializable
internal data object ProfileRoute

@Serializable
internal data object AccessRoute

@Serializable
internal data object StorageRoute

@Serializable
internal data object SettingsRoute

@Composable
fun GallebApp(services: Services) {
    val session by services.signIn.state.collectAsStateWithLifecycle()
    val link by services.link.collectAsStateWithLifecycle()
    val context = LocalContext.current.applicationContext
    val appearance = remember(context) { AppearanceSettings(context) }
    CompositionLocalProvider(LocalAppearance provides appearance, LocalMapImages provides services.mapImages) {
        GallebTheme(appearance.selected) {
            Box(Modifier.fillMaxSize().pageBackground()) {
                val status = session.status
                val demo = session.demo
                val signIn = services.signIn
                // Not a link that arrived in the meantime.
                val forget: (GalleryLink) -> Unit = { services.link.compareAndSet(it, null) }
                val openDemo = {
                    services.link.value = null
                    signIn.openDemo()
                }
                when {
                    demo != null -> key(demo) {
                        Gallery(demo, services.downloads, services.scans, demoAccount, provider = null, link, forget, signIn::signOut)
                    }
                    status is AuthStatus.SignedIn && session.progress != SessionState.Progress.SigningOut ->
                        key(status.account.id) {
                            Gallery(
                                services.api, services.downloads, services.scans, status.account, session.provider,
                                link, forget, signIn::signOut,
                                onDemo = {
                                    services.link.value = null
                                    signIn.signOutAndOpenDemo()
                                },
                            )
                        }
                    status == AuthStatus.Loading && session.progress == null -> LoadingAuthentication(openDemo)
                    else -> SignInScreen(
                        session,
                        link,
                        onSignIn = {
                            // The page told already that this link opens nothing.
                            if (link?.isDemo == true) services.link.value = null
                            signIn.signIn(it)
                        },
                        signIn::retry,
                        openDemo,
                    )
                }
            }
        }
    }
}

/** Usually takes a moment only, so the text waits to avoid a flash. When it takes longer, the demo is offered too. */
@Composable
private fun LoadingAuthentication(onDemo: () -> Unit) {
    var isSlow by remember { mutableStateOf(false) }
    var isStuck by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        delay(600.milliseconds)
        isSlow = true
        delay(1400.milliseconds)
        isStuck = true
    }
    Box(Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            if (isSlow) MutedText(stringResource(R.string.loading_authentication), Modifier.announced())
            if (isStuck) DemoEntry(isEnabled = true, onDemo, Modifier.padding(top = 24.dp).widthIn(max = 360.dp))
        }
    }
}

/**
 * Everything that a signed-in user, or the user of the demo, sees. Its view models, and with them the photos, are
 * gone after signing out.
 *
 * @param link the link to open next.
 */
@Composable
private fun Gallery(
    source: GallerySource,
    downloads: AlbumDownloads,
    scans: FaceScans,
    account: Account,
    provider: Provider?,
    link: GalleryLink?,
    onLinkDone: (GalleryLink) -> Unit,
    onSignOut: () -> Unit,
    onDemo: () -> Unit = {},
) {
    CompositionLocalProvider(LocalViewModelStoreOwner provides rememberViewModelStoreOwner()) {
        val context = LocalContext.current.applicationContext
        val gallery = viewModel { GalleryViewModel(source, context, downloads, scans) }
        val albums by gallery.albums.state.collectAsStateWithLifecycle()
        LaunchedEffect(albums.problem) {
            if (albums.problem == Problem.NoAccess || albums.problem is Problem.SignedOut) {
                gallery.uploads.clear()
                downloads.clear()
                scans.clear()
            }
        }
        LifecycleStartEffect(gallery) {
            gallery.uploads.setShown(true)
            onStopOrDispose { gallery.uploads.setShown(false) }
        }
        if (albums.problem == Problem.NoAccess) {
            NoAccessScreen(gallery, account, onSignOut, onDemo)
        } else {
            Pages(gallery, account, provider, link?.takeIf { it.isDemo == gallery.isDemo }, onLinkDone, onSignOut)
            UploadAnnouncements(gallery)
            DownloadDialog(gallery)
            ScanDialogs(gallery)
        }
        if (link != null && link.isDemo != gallery.isDemo) {
            LinkElsewhereDialog(link, onForget = { onLinkDone(link) }, onLeaveDemo = onSignOut)
        }
    }
}

@Composable
private fun Pages(
    gallery: GalleryViewModel,
    account: Account,
    provider: Provider?,
    link: GalleryLink?,
    onLinkDone: (GalleryLink) -> Unit,
    onSignOut: () -> Unit,
) {
    val navigation = rememberNavController()
    val drawer = rememberDrawerState(DrawerValue.Closed)
    val menu = remember { MenuState() }
    val scope = rememberCoroutineScope()
    val openProfile = { navigation.navigate(ProfileRoute) { launchSingleTop = true } }
    val openSettings = { navigation.navigate(SettingsRoute) { launchSingleTop = true } }
    val openStorage = { navigation.navigate(StorageRoute) { launchSingleTop = true } }
    val header = Header(
        account,
        gallery.images,
        onMenu = { scope.launch { drawer.open() } },
        onProfile = openProfile,
        onSignOut = onSignOut,
    )
    ModalNavigationDrawer(
        drawerContent = {
            ModalDrawerSheet(
                drawer,
                Modifier.width(300.dp),
                drawerShape = RectangleShape,
                drawerContainerColor = palette.surface,
                drawerContentColor = palette.text,
            ) {
                // Screen readers would find the closed menu too.
                if (drawer.isOpen || drawer.isAnimationRunning || drawer.targetValue == DrawerValue.Open) {
                    val storage by gallery.storage.state.collectAsStateWithLifecycle()
                    val favorites by gallery.favorites.state.collectAsStateWithLifecycle()
                    val search by gallery.search.state.collectAsStateWithLifecycle()
                    val hasOverview by gallery.overview.isAvailable.collectAsStateWithLifecycle()
                    val listing by gallery.listing.collectAsStateWithLifecycle()
                    val entry by navigation.currentBackStackEntryAsState()
                    fun closing(action: () -> Unit) = {
                        scope.launch { drawer.close() }
                        action()
                    }
                    val month by remember(menu) { derivedStateOf { menu.month?.invoke() } }
                    val toAlbums: () -> Unit = { navigation.popBackStack(AlbumsRoute, inclusive = false) }
                    GalleryMenu(
                        listing.data.orEmpty(),
                        entry?.destination?.place(),
                        menu.album,
                        month,
                        gallery.views,
                        gallery.images,
                        MenuActions(
                            onSearch = closing {
                                navigation.navigate(SearchRoute()) {
                                    popUpTo(AlbumsRoute)
                                    launchSingleTop = true
                                }
                            }.takeIf { search.isAvailable },
                            onAlbums = closing(toAlbums),
                            onFavorites = closing {
                                navigation.navigate(FavoritesRoute) {
                                    popUpTo(AlbumsRoute)
                                    launchSingleTop = true
                                }
                            }.takeIf { favorites.isAvailable },
                            onMap = closing {
                                navigation.navigate(MapRoute()) {
                                    popUpTo(AlbumsRoute)
                                    launchSingleTop = true
                                }
                            }.takeIf { hasOverview },
                            onCalendar = closing {
                                navigation.navigate(CalendarRoute()) {
                                    popUpTo(AlbumsRoute)
                                    launchSingleTop = true
                                }
                            }.takeIf { hasOverview },
                            onAlbum = { album ->
                                closing {
                                    navigation.navigate(AlbumRoute(album.id)) {
                                        popUpTo(AlbumsRoute)
                                        launchSingleTop = true
                                    }
                                }()
                            },
                            onJump = { key ->
                                closing {
                                    if (menu.album == null) toAlbums()
                                    menu.jump = Jump(key)
                                }()
                            },
                            onAccess = closing {
                                navigation.navigate(AccessRoute) {
                                    popUpTo(AlbumsRoute)
                                    launchSingleTop = true
                                }
                            }.takeIf { listing.data.orEmpty().withVisibleAccess().isNotEmpty() },
                            onStorage = closing(openStorage).takeIf { storage.allowed },
                            onSettings = closing(openSettings),
                            onProfile = closing(openProfile),
                            onSignOut = onSignOut,
                        ),
                    )
                }
            }
        },
        drawerState = drawer,
        // Swipes from the edge go back, or to the next photo.
        gesturesEnabled = drawer.isOpen,
    ) {
        NavHost(
            navigation,
            startDestination = AlbumsRoute,
            enterTransition = { fadeIn(tween(200)) },
            exitTransition = { fadeOut(tween(200)) },
        ) {
            composable<AlbumsRoute> { entry ->
                AlbumsScreen(
                    gallery,
                    header,
                    menu,
                    onOpen = { album ->
                        // Ignores a second tap while the album opens.
                        if (entry.lifecycle.currentState == Lifecycle.State.RESUMED) navigation.navigate(AlbumRoute(album.id))
                    },
                    onSearch = { navigation.navigate(SearchRoute()) { launchSingleTop = true } },
                    onDay = { navigation.navigate(CalendarRoute(date = it)) { launchSingleTop = true } },
                )
            }
            composable<AlbumRoute> { entry ->
                val (id, photo, person, showsPeople) = entry.toRoute<AlbumRoute>()
                val album = viewModel {
                    val known = gallery.albums.state.value.data?.find { it.id == id }
                    AlbumViewModel(gallery.api, id, known, gallery.pictures, gallery.otherAlbums, gallery.overview::onChanged)
                }
                AlbumScreen(
                    album, gallery, header, menu, photo, person,
                    startTab = when {
                        showsPeople -> AlbumTab.People
                        person != null -> AlbumTab.Faces
                        else -> AlbumTab.Photos
                    },
                    onPhoto = { navigation.navigate(AlbumRoute(it.albumId, it.photoId)) { popUpTo(AlbumsRoute) } },
                    onPersonElsewhere = { navigation.navigate(AlbumRoute(it.albumId, person = it.personId)) { popUpTo(AlbumsRoute) } },
                    onAlbum = { albumId, photoId -> navigation.navigate(AlbumRoute(albumId, photoId)) },
                    onSearch = { navigation.navigate(SearchRoute(id)) { launchSingleTop = true } },
                    onMap = { navigation.navigate(MapRoute(id)) { launchSingleTop = true } },
                    onCalendar = { navigation.navigate(CalendarRoute(id)) { launchSingleTop = true } },
                    onBack = { navigation.popBackStack(AlbumsRoute, inclusive = false) },
                )
            }
            composable<SearchRoute> { entry ->
                SearchScreen(
                    gallery,
                    header,
                    entry.toRoute<SearchRoute>().album,
                    onAlbum = { albumId, photoId -> navigation.navigate(AlbumRoute(albumId, photoId)) },
                    onBack = { navigation.popBackStack(AlbumsRoute, inclusive = false) },
                )
            }
            composable<FavoritesRoute> {
                FavoritesScreen(
                    gallery,
                    header,
                    onAlbum = { albumId, photoId -> navigation.navigate(AlbumRoute(albumId, photoId)) },
                    onBack = { navigation.popBackStack(AlbumsRoute, inclusive = false) },
                )
            }
            composable<MapRoute> { entry ->
                val albumId = entry.toRoute<MapRoute>().album
                MapScreen(
                    viewModel { OverviewViewModel(gallery, albumId) },
                    gallery,
                    header,
                    onAlbum = { id, photoId -> navigation.navigate(AlbumRoute(id, photoId)) },
                    onBack = { navigation.popBackStack() },
                )
            }
            composable<CalendarRoute> { entry ->
                val (albumId, date) = entry.toRoute<CalendarRoute>()
                CalendarScreen(
                    viewModel { OverviewViewModel(gallery, albumId) },
                    gallery,
                    header,
                    date,
                    onAlbum = { id, photoId -> navigation.navigate(AlbumRoute(id, photoId)) },
                    onBack = { navigation.popBackStack() },
                )
            }
            composable<ProfileRoute> {
                ProfileScreen(
                    gallery, header, provider, openSettings,
                    onBack = { navigation.popBackStack<ProfileRoute>(inclusive = true) },
                )
            }
            composable<SettingsRoute> {
                SettingsScreen(
                    gallery, header, openStorage,
                    onBack = { navigation.popBackStack<SettingsRoute>(inclusive = true) },
                )
            }
            composable<AccessRoute> { entry ->
                AccessScreen(
                    gallery,
                    header,
                    onAlbum = { id ->
                        if (entry.lifecycle.currentState == Lifecycle.State.RESUMED) {
                            navigation.navigate(AlbumRoute(id, showsPeople = true))
                        }
                    },
                    onBack = { navigation.popBackStack(AlbumsRoute, inclusive = false) },
                )
            }
            composable<StorageRoute> {
                StorageScreen(gallery, header, onBack = { navigation.popBackStack<StorageRoute>(inclusive = true) })
            }
        }
    }
    var linkProblem by remember(link) { mutableStateOf<Problem?>(null) }
    var linkAttempt by remember(link) { mutableStateOf(0) }
    LaunchedEffect(link, linkAttempt) {
        if (link == null) return@LaunchedEffect
        if (!drawer.isClosed) drawer.close()
        val albumId = try {
            link.albumId ?: gallery.api.resolveAlbumAlias(checkNotNull(link.alias))
        } catch (e: GalleryException) {
            if (e.problem == Problem.NoAccess) gallery.albums.refresh() else linkProblem = e.problem
            return@LaunchedEffect
        }
        navigation.navigate(AlbumRoute(albumId, link.photoId)) { popUpTo(AlbumsRoute) }
        // A user without access to any album leaves these pages. The link then opens once they were given access.
        gallery.albums.state.first { it.data != null }
        onLinkDone(link)
    }
    if (link != null) linkProblem?.let { problem ->
        val close = { onLinkDone(link) }
        AlertDialog(
            onDismissRequest = close,
            text = { Text(problem.text()) },
            confirmButton = {
                if (problem.isTemporary) {
                    TextButton({ linkProblem = null; linkAttempt++ }) { Text(stringResource(R.string.retry)) }
                } else {
                    TextButton(close) { Text(stringResource(R.string.close)) }
                }
            },
            dismissButton = if (problem.isTemporary) {
                { TextButton(close) { Text(stringResource(R.string.close)) } }
            } else null,
        )
    }
}

private fun NavDestination.place(): MenuPlace? = when {
    hasRoute<AlbumsRoute>() -> MenuPlace.Albums
    hasRoute<SearchRoute>() -> MenuPlace.Search
    hasRoute<FavoritesRoute>() -> MenuPlace.Favorites
    hasRoute<MapRoute>() -> MenuPlace.Map
    hasRoute<CalendarRoute>() -> MenuPlace.Calendar
    hasRoute<AlbumRoute>() -> MenuPlace.Album
    hasRoute<AccessRoute>() -> MenuPlace.Access
    hasRoute<StorageRoute>() -> MenuPlace.Storage
    hasRoute<SettingsRoute>() -> MenuPlace.Settings
    hasRoute<ProfileRoute>() -> MenuPlace.Profile
    else -> null
}
