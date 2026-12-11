<?php
/**
 * API Route: Find posts that contain a specific block.
 *
 * @since 3.3.0
 * @package blockmanager
 */

add_action(
	'rest_api_init',
	function () {
		$my_namespace = 'gbm';
		$my_endpoint  = '/block_finder';
		register_rest_route(
			$my_namespace,
			$my_endpoint,
			array(
				'methods'             => 'POST',
				'callback'            => 'block_manager_block_finder',
				'permission_callback' => function () {
					return Gutenberg_Block_Manager::has_access();
				},
			)
		);
	}
);

/**
 * Find all posts containing a specific block type.
 *
 * @param WP_REST_Request $request The API request data.
 * @since 3.3.0
 */
function block_manager_block_finder( WP_REST_Request $request ) {
	if ( is_user_logged_in() && current_user_can( apply_filters( 'block_manager_user_role', 'activate_plugins' ) ) ) {
		global $wpdb;

		$body = json_decode( $request->get_body(), true );

		if ( ! $body || empty( $body['block'] ) ) {
			wp_send_json(
				[
					'success' => false,
					'msg'     => __( 'A block name is required.', 'block-manager' ),
				]
			);
		}

		$block    = sanitize_text_field( $body['block'] );
		$page     = isset( $body['page'] ) ? max( 1, absint( $body['page'] ) ) : 1;
		$per_page = 20;
		$offset   = ( $page - 1 ) * $per_page;

		// Strip 'core/' prefix since WP stores core blocks without it.
		// e.g. core/paragraph is stored as <!-- wp:paragraph --> in post_content.
		$block_name = preg_replace( '/^core\//', '', $block );

		// Optional attributes that identify a block variation, e.g. { "providerNameSlug": "youtube" }.
		$attrs = block_manager_finder_sanitize_attrs( isset( $body['attrs'] ) ? $body['attrs'] : [] );

		// Statuses where the block matters: it's live, or someone will open it in the editor.
		// Excludes trash, auto-draft and inherit (revisions and autosaves).
		$statuses = (array) apply_filters( 'block_manager_finder_post_statuses', [ 'publish', 'future', 'private', 'draft', 'pending' ] );
		$statuses = array_values( array_filter( array_map( 'sanitize_key', $statuses ) ) );
		if ( empty( $statuses ) ) {
			$statuses = [ 'publish' ];
		}

		// Check transient cache.
		$cache_key = 'gbm_block_finder_' . md5( 'v4_' . wp_json_encode( $statuses ) . get_stylesheet() . '_' . $block_name . '_' . wp_json_encode( $attrs ) . '_' . $page );
		$cached    = get_transient( $cache_key );

		if ( false !== $cached ) {
			wp_send_json( $cached );
			return;
		}

		// Get all public post types, plus synced patterns.
		$post_types    = get_post_types( [ 'public' => true ], 'names' );
		$post_types    = array_values( $post_types );
		$post_types[]  = 'wp_block';
		$placeholders  = implode( ', ', array_fill( 0, count( $post_types ), '%s' ) );
		$status_placeholders = implode( ', ', array_fill( 0, count( $statuses ), '%s' ) );

		// Build the LIKE pattern for the block comment.
		// Matches: <!-- wp:blockname --> and <!-- wp:blockname {attrs} --> and <!-- wp:blockname /-->
		// The trailing space is required so e.g. `button` doesn't also match `buttons`.
		$like_pattern = '%<!-- wp:' . $wpdb->esc_like( $block_name ) . ' %';

		// For variations, require each attribute inside this block's own comment.
		// The LIKE above stays as a cheap first filter.
		$attr_sql  = '';
		$attr_args = [];
		foreach ( $attrs as $key => $value ) {
			$attr_sql   .= ' AND post_content REGEXP %s';
			$attr_args[] = block_manager_finder_attr_regex( $block_name, $key, $value );
		}

		// Count total results.
		// phpcs:disable WordPress.DB.PreparedSQL.InterpolatedNotPrepared
		$count_query = $wpdb->prepare(
			"SELECT COUNT(DISTINCT ID) FROM {$wpdb->posts}
			WHERE post_status IN ($status_placeholders)
			AND post_type IN ($placeholders)
			AND post_content LIKE %s
			{$attr_sql}",
			array_merge( $statuses, $post_types, [ $like_pattern ], $attr_args )
		);
		$total = (int) $wpdb->get_var( $count_query );

		// Get paginated results.
		$results_query = $wpdb->prepare(
			"SELECT ID, post_title, post_type, post_status FROM {$wpdb->posts}
			WHERE post_status IN ($status_placeholders)
			AND post_type IN ($placeholders)
			AND post_content LIKE %s
			{$attr_sql}
			ORDER BY ( post_status = 'publish' ) DESC, post_date DESC, ID DESC
			LIMIT %d OFFSET %d",
			array_merge( $statuses, $post_types, [ $like_pattern ], $attr_args, [ $per_page, $offset ] )
		);
		$results = $wpdb->get_results( $results_query );
		// phpcs:enable WordPress.DB.PreparedSQL.InterpolatedNotPrepared

		$posts = [];
		if ( $results ) {
			foreach ( $results as $post ) {
				$status_object = get_post_status_object( $post->post_status );
				$posts[]       = [
					'id'           => (int) $post->ID,
					'title'        => $post->post_title ? $post->post_title : __( '(no title)', 'block-manager' ),
					'type'         => $post->post_type,
					'type_label'   => block_manager_finder_type_label( $post->post_type ),
					'status'       => $post->post_status,
					// Only non-published statuses get a badge: Draft, Pending, Scheduled, Private.
					'status_label' => 'publish' !== $post->post_status && $status_object ? $status_object->label : '',
					'edit_url'     => get_edit_post_link( $post->ID, 'raw' ),
				];
			}
		}

		$response = [
			'success'        => true,
			// Content: posts, pages, custom post types and synced patterns. Paginated.
			'posts'          => $posts,
			'total'          => $total,
			'page'           => $page,
			'per_page'       => $per_page,
			// Templates and theme patterns are few, so they're returned in full with page 1.
			'templates'      => 1 === $page ? block_manager_finder_search_templates( $block_name, $attrs ) : [],
			'theme_patterns' => 1 === $page ? block_manager_finder_search_theme_patterns( $block_name, $attrs ) : [],
		];

		// Cache for 1 hour.
		set_transient( $cache_key, $response, HOUR_IN_SECONDS );

		wp_send_json( $response );
	}
}

/**
 * Search the site's templates and template parts for a block.
 *
 * Covers theme and plugin template files and Site Editor customizations (core merges
 * these, so each template appears once). Patterns placed inside a template
 * (<!-- wp:pattern {"slug":"…"} /-->) are expanded before matching.
 *
 * @param string $block_name The block name, without the core/ prefix.
 * @param array  $attrs      Sanitized variation attributes.
 * @return array             Matching templates.
 * @since 3.3.0
 */
function block_manager_finder_search_templates( $block_name, $attrs ) {
	$items = [];
	if ( ! function_exists( 'get_block_templates' ) ) {
		return $items;
	}

	foreach ( [ 'wp_template', 'wp_template_part' ] as $template_type ) {
		$type_object = get_post_type_object( $template_type );
		foreach ( get_block_templates( [], $template_type ) as $template ) {
			$content = block_manager_finder_expand_patterns( (string) $template->content );
			if ( ! block_manager_finder_content_has_block( $content, $block_name, $attrs ) ) {
				continue;
			}
			$edit_url = '';
			if ( $type_object && ! empty( $type_object->_edit_link ) ) {
				// Same format core uses in get_edit_post_link() for templates.
				$edit_url = admin_url( sprintf( $type_object->_edit_link, $template_type, rawurlencode( $template->id ) ) );
			}
			$source  = block_manager_finder_template_source( $template );
			$items[] = [
				'id'           => $template->id,
				'title'        => $template->title ? $template->title : $template->slug,
				'type'         => $template_type,
				'type_label'   => block_manager_finder_type_label( $template_type ),
				'source'       => $source['key'],
				'source_label' => $source['label'],
				'edit_url'     => $edit_url,
			];
		}
	}

	return $items;
}

/**
 * Work out where a template comes from.
 *
 * - theme:      an unmodified theme file.
 * - plugin:     an unmodified plugin file, e.g. WooCommerce.
 * - customized: a theme or plugin template edited in the Site Editor.
 * - custom:     a template created in the Site Editor.
 *
 * @param WP_Block_Template $template The template.
 * @return array                      [ 'key' => string, 'label' => string ].
 * @since 3.3.0
 */
function block_manager_finder_template_source( $template ) {
	if ( 'custom' === $template->source ) {
		$has_original = ! empty( $template->has_theme_file ) || 'plugin' === $template->origin;
		return $has_original
			? [ 'key' => 'customized', 'label' => __( 'Customized', 'block-manager' ) ]
			: [ 'key' => 'custom', 'label' => __( 'Custom', 'block-manager' ) ];
	}

	if ( 'plugin' === $template->source ) {
		// Plugin slug is in ->plugin (WP 6.7+) or the first part of ->theme, e.g. "woocommerce/woocommerce".
		$slug = ! empty( $template->plugin ) ? $template->plugin : strtok( (string) $template->theme, '/' );
		return [
			'key'   => 'plugin',
			'label' => block_manager_finder_plugin_name( $slug ),
		];
	}

	return [ 'key' => 'theme', 'label' => __( 'Theme', 'block-manager' ) ];
}

/**
 * Get a plugin's display name from its folder slug.
 *
 * @param string $slug The plugin folder, e.g. "woocommerce".
 * @return string      The plugin name, or a readable version of the slug.
 * @since 3.3.0
 */
function block_manager_finder_plugin_name( $slug ) {
	static $names = null;
	if ( null === $names ) {
		$names = [];
		if ( ! function_exists( 'get_plugins' ) ) {
			require_once ABSPATH . 'wp-admin/includes/plugin.php';
		}
		foreach ( get_plugins() as $file => $data ) {
			$names[ dirname( $file ) ] = $data['Name'];
		}
	}
	if ( isset( $names[ $slug ] ) ) {
		return $names[ $slug ];
	}
	return $slug ? ucwords( str_replace( [ '-', '_' ], ' ', $slug ) ) : __( 'Plugin', 'block-manager' );
}

/**
 * Search the active theme's patterns (and its parent theme's) for a block.
 *
 * These are available to use, not necessarily used: a pattern that's placed in a
 * template is already counted through that template. Core and plugin patterns
 * are not included.
 *
 * @param string $block_name The block name, without the core/ prefix.
 * @param array  $attrs      Sanitized variation attributes.
 * @return array             Matching patterns.
 * @since 3.3.0
 */
function block_manager_finder_search_theme_patterns( $block_name, $attrs ) {
	$items    = [];
	$registry = class_exists( 'WP_Block_Patterns_Registry' ) ? WP_Block_Patterns_Registry::get_instance() : null;
	$themes   = [ wp_get_theme() ];
	if ( wp_get_theme()->parent() ) {
		$themes[] = wp_get_theme()->parent();
	}
	$seen = [];
	foreach ( $themes as $theme ) {
		if ( ! $registry || ! method_exists( $theme, 'get_block_patterns' ) ) {
			break; // WP < 6.4.
		}
		foreach ( $theme->get_block_patterns() as $pattern_data ) {
			$slug = isset( $pattern_data['slug'] ) ? $pattern_data['slug'] : '';
			if ( ! $slug || isset( $seen[ $slug ] ) || ! $registry->is_registered( $slug ) ) {
				continue;
			}
			$seen[ $slug ] = true;
			$pattern       = $registry->get_registered( $slug );
			$content       = block_manager_finder_expand_patterns( isset( $pattern['content'] ) ? (string) $pattern['content'] : '' );
			if ( ! block_manager_finder_content_has_block( $content, $block_name, $attrs ) ) {
				continue;
			}
			$items[] = [
				'id'         => $slug,
				'title'      => ! empty( $pattern['title'] ) ? $pattern['title'] : $slug,
				'type'       => 'theme_pattern',
				'type_label' => __( 'Theme Pattern', 'block-manager' ),
				'edit_url'   => '', // Theme pattern files can't be edited in the admin.
			];
		}
	}

	return $items;
}

/**
 * Replace pattern references with the pattern's content, so blocks inside
 * patterns placed in a template are found.
 *
 * @param string $content The block content.
 * @param int    $depth   Current nesting depth.
 * @return string         The content with patterns expanded.
 * @since 3.3.0
 */
function block_manager_finder_expand_patterns( $content, $depth = 0 ) {
	if ( $depth > 3 || false === strpos( $content, '<!-- wp:pattern ' ) || ! class_exists( 'WP_Block_Patterns_Registry' ) ) {
		return $content;
	}
	$registry = WP_Block_Patterns_Registry::get_instance();
	return preg_replace_callback(
		'/<!-- wp:pattern (\{[^>]*?\}) \/-->/',
		function ( $matches ) use ( $registry, $depth ) {
			$attrs = json_decode( $matches[1], true );
			$slug  = isset( $attrs['slug'] ) ? $attrs['slug'] : '';
			if ( ! $slug || ! $registry->is_registered( $slug ) ) {
				return $matches[0];
			}
			$pattern = $registry->get_registered( $slug );
			return $matches[0] . block_manager_finder_expand_patterns( isset( $pattern['content'] ) ? (string) $pattern['content'] : '', $depth + 1 );
		},
		$content
	);
}

/**
 * Check whether block content contains a block, optionally with variation attributes.
 * Uses the same matching rules as the database search.
 *
 * @param string $content    The block content.
 * @param string $block_name The block name, without the core/ prefix.
 * @param array  $attrs      Sanitized variation attributes.
 * @return bool
 * @since 3.3.0
 */
function block_manager_finder_content_has_block( $content, $block_name, $attrs ) {
	if ( false === strpos( $content, '<!-- wp:' . $block_name . ' ' ) ) {
		return false;
	}
	foreach ( $attrs as $key => $value ) {
		$regex = block_manager_finder_attr_regex( $block_name, $key, $value );
		if ( ! preg_match( '#' . str_replace( '#', '\#', $regex ) . '#', $content ) ) {
			return false;
		}
	}
	return true;
}

/**
 * Get the singular label for a post type.
 *
 * @param string $post_type The post type name.
 * @return string           The label.
 * @since 3.3.0
 */
function block_manager_finder_type_label( $post_type ) {
	$object = get_post_type_object( $post_type );
	return $object ? $object->labels->singular_name : $post_type;
}

/**
 * Sanitize the variation attributes sent with a Block Finder request.
 * Only simple key/value pairs are allowed, and only a few of them.
 *
 * @param mixed $attrs Raw attributes from the request.
 * @return array       Sanitized attributes, sorted by key.
 * @since 3.3.0
 */
function block_manager_finder_sanitize_attrs( $attrs ) {
	if ( ! is_array( $attrs ) ) {
		return [];
	}
	$clean = [];
	foreach ( $attrs as $key => $value ) {
		if ( ! is_string( $key ) || ! preg_match( '/^[A-Za-z0-9_-]{1,64}$/', $key ) ) {
			continue;
		}
		if ( is_array( $value ) ) {
			// A list of values matches any of them, e.g. [ "twitter", "x" ].
			$values = array_values( array_filter( $value, 'block_manager_finder_is_valid_attr_value' ) );
			$values = array_slice( array_unique( $values, SORT_REGULAR ), 0, 5 );
			if ( empty( $values ) ) {
				continue;
			}
			$value = 1 === count( $values ) ? $values[0] : $values;
		} elseif ( ! block_manager_finder_is_valid_attr_value( $value ) ) {
			continue;
		}
		$clean[ $key ] = $value;
		if ( count( $clean ) >= 5 ) {
			break;
		}
	}
	ksort( $clean ); // Stable cache key regardless of order.
	return $clean;
}

/**
 * Check a single variation attribute value is a simple, reasonably short scalar.
 *
 * @param mixed $value The value to check.
 * @return bool
 * @since 3.3.0
 */
function block_manager_finder_is_valid_attr_value( $value ) {
	if ( is_string( $value ) ) {
		return strlen( $value ) <= 200;
	}
	return is_bool( $value ) || is_int( $value ) || is_float( $value );
}

/**
 * Build a MySQL regular expression that matches a block comment containing an attribute.
 *
 * e.g. <!-- wp:embed \{[^>]*"providerNameSlug":"youtube"
 *
 * Serialized block attributes never contain a raw ">" (WordPress escapes it as >),
 * so [^>]* can't run past the end of the block comment into another block.
 *
 * @param string $block_name The block name, without the core/ prefix.
 * @param string $key        The attribute name.
 * @param mixed  $value      The attribute value, or a list of values to match any of.
 * @return string            The regular expression.
 * @since 3.3.0
 */
function block_manager_finder_attr_regex( $block_name, $key, $value ) {
	$fragments = [];
	foreach ( (array) $value as $single ) {
		$fragments[] = block_manager_finder_regex_quote( block_manager_finder_attr_fragment( $key, $single ) );
	}
	$match = 1 === count( $fragments ) ? $fragments[0] : '(' . implode( '|', $fragments ) . ')';

	return block_manager_finder_regex_quote( '<!-- wp:' . $block_name . ' {' ) . '[^>]*' . $match;
}

/**
 * Encode one attribute exactly as WordPress saves it, without the outer braces.
 *
 * e.g. "providerNameSlug":"youtube"
 *
 * @param string $key   The attribute name.
 * @param mixed  $value The attribute value.
 * @return string       The encoded attribute.
 * @since 3.3.0
 */
function block_manager_finder_attr_fragment( $key, $value ) {
	if ( function_exists( 'serialize_block_attributes' ) ) {
		$encoded = serialize_block_attributes( [ $key => $value ] );
	} else {
		// Mirrors serialize_block_attributes() for WP < 5.3.1.
		$encoded = wp_json_encode( [ $key => $value ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE );
		$encoded = preg_replace( '/--/', '\\u002d\\u002d', $encoded );
		$encoded = preg_replace( '/</', '\\u003c', $encoded );
		$encoded = preg_replace( '/>/', '\\u003e', $encoded );
		$encoded = preg_replace( '/&/', '\\u0026', $encoded );
		$encoded = preg_replace( '/\\\\"/', '\\u0022', $encoded );
	}
	return substr( $encoded, 1, -1 );
}

/**
 * Escape regular expression special characters for MySQL REGEXP.
 *
 * @param string $str The string to escape.
 * @return string     The escaped string.
 * @since 3.3.0
 */
function block_manager_finder_regex_quote( $str ) {
	return preg_replace( '/[.\\\\+*?\[\]^$(){}|]/', '\\\\$0', $str );
}

/**
 * Clear Block Finder transient cache when a post is saved or deleted.
 *
 * @since 3.3.0
 */
function block_manager_clear_finder_cache() {
	global $wpdb;
	$wpdb->query( "DELETE FROM {$wpdb->options} WHERE option_name LIKE '\\_transient\\_gbm\\_block\\_finder\\_%' OR option_name LIKE '\\_transient\\_timeout\\_gbm\\_block\\_finder\\_%'" ); // phpcs:ignore WordPress.DB.DirectDatabaseQuery
}
add_action( 'save_post', 'block_manager_clear_finder_cache' );
add_action( 'delete_post', 'block_manager_clear_finder_cache' );
add_action( 'wp_trash_post', 'block_manager_clear_finder_cache' );
// Theme templates and patterns change when the theme is switched or updated.
add_action( 'switch_theme', 'block_manager_clear_finder_cache' );
add_action( 'upgrader_process_complete', 'block_manager_clear_finder_cache' );
