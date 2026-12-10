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

		// Check transient cache.
		$cache_key = 'gbm_block_finder_' . md5( $block_name . '_' . wp_json_encode( $attrs ) . '_' . $page );
		$cached    = get_transient( $cache_key );

		if ( false !== $cached ) {
			wp_send_json( $cached );
			return;
		}

		// Get all public post types.
		$post_types    = get_post_types( [ 'public' => true ], 'names' );
		$post_types    = array_values( $post_types );
		$placeholders  = implode( ', ', array_fill( 0, count( $post_types ), '%s' ) );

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
			WHERE post_status = 'publish'
			AND post_type IN ($placeholders)
			AND post_content LIKE %s
			{$attr_sql}",
			array_merge( $post_types, [ $like_pattern ], $attr_args )
		);
		$total = (int) $wpdb->get_var( $count_query );

		// Get paginated results.
		$results_query = $wpdb->prepare(
			"SELECT ID, post_title, post_type FROM {$wpdb->posts}
			WHERE post_status = 'publish'
			AND post_type IN ($placeholders)
			AND post_content LIKE %s
			{$attr_sql}
			ORDER BY post_date DESC
			LIMIT %d OFFSET %d",
			array_merge( $post_types, [ $like_pattern ], $attr_args, [ $per_page, $offset ] )
		);
		$results = $wpdb->get_results( $results_query );
		// phpcs:enable WordPress.DB.PreparedSQL.InterpolatedNotPrepared

		$posts = [];
		if ( $results ) {
			foreach ( $results as $post ) {
				$posts[] = [
					'id'       => (int) $post->ID,
					'title'    => $post->post_title ? $post->post_title : __( '(no title)', 'block-manager' ),
					'type'     => $post->post_type,
					'edit_url' => get_edit_post_link( $post->ID, 'raw' ),
				];
			}
		}

		$response = [
			'success'  => true,
			'posts'    => $posts,
			'total'    => $total,
			'page'     => $page,
			'per_page' => $per_page,
		];

		// Cache for 1 hour.
		set_transient( $cache_key, $response, HOUR_IN_SECONDS );

		wp_send_json( $response );
	}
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
